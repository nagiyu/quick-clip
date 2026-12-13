/**
 * @jest-environment node
 */

import { reportErrorEvent } from '@nagiyu/aws';
import { resetInMemoryRepositories, type JobRepository } from '@nagiyu/quick-clip-core';
import { createUsageService } from '@/lib/server/usage-context';
import { getBatchClient, getS3Client } from '@/lib/server/aws';
import { POST } from '@/app/api/jobs/[jobId]/complete-upload/route';

const mockGetById = jest.fn();
const mockUpdateBatchJobId = jest.fn();
const mockMarkUsageReleased = jest.fn();

jest.mock('@nagiyu/quick-clip-core', () => ({
  ...jest.requireActual('@nagiyu/quick-clip-core'),
  createJobRepository: jest.fn().mockImplementation(
    () =>
      ({
        create: jest.fn(),
        getById: mockGetById,
        updateBatchJobId: mockUpdateBatchJobId,
        markUsageReleased: mockMarkUsageReleased,
      }) as unknown as JobRepository
  ),
}));

jest.mock('@nagiyu/aws', () => ({
  ...jest.requireActual('@nagiyu/aws'),
  reportErrorEvent: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/lib/server/aws', () => ({
  getBatchClient: jest.fn(),
  getBatchJobDefinitionPrefix: jest.fn(() => 'nagiyu-quick-clip-dev'),
  getBatchJobQueueArn: jest.fn(() => 'arn:aws:batch:us-east-1:123456789012:job-queue/quick-clip'),
  getBucketName: jest.fn(() => 'test-bucket'),
  getS3Client: jest.fn(),
}));

// セッションの検証 (next-auth) を読み込まないため差し替える。利用回数の戻しはセッションを使わない
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }));

jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

// 期限を過ぎていないことを示す、十分に先の時刻 (ミリ秒)
const FUTURE_EXPIRES_AT = 4102444800000;

// 期限を過ぎていることを示す、過去の時刻 (ミリ秒)
const PAST_EXPIRES_AT = 1;

describe('POST /api/jobs/[jobId]/complete-upload', () => {
  const mockedGetBatchClient = getBatchClient as jest.MockedFunction<typeof getBatchClient>;
  const mockedGetS3Client = getS3Client as jest.MockedFunction<typeof getS3Client>;
  const batchSend = jest.fn();
  const s3Send = jest.fn();
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockedGetBatchClient.mockReturnValue({
      send: batchSend.mockResolvedValue({ jobId: 'batch-job-1' }),
    } as unknown as ReturnType<typeof getBatchClient>);
    mockedGetS3Client.mockReturnValue({
      send: s3Send.mockResolvedValue({}),
    } as unknown as ReturnType<typeof getS3Client>);
    mockGetById.mockResolvedValue({
      jobId: 'job-1',
      originalFileName: 'movie.mp4',
      fileSize: 1024,
      createdAt: 1,
      expiresAt: FUTURE_EXPIRES_AT,
    });
    mockUpdateBatchJobId.mockResolvedValue(undefined);
    mockMarkUsageReleased.mockResolvedValue(true);
    process.env.USE_IN_MEMORY_DB = 'true';
    resetInMemoryRepositories();
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    delete process.env.USE_IN_MEMORY_DB;
  });

  const givenJobWithUsage = async (): Promise<void> => {
    const consumed = await createUsageService().consume({
      subject: 'USER#u1',
      tier: 'free',
      aiAnalysis: false,
    });
    if (!consumed.ok) {
      throw new Error('数えられるはず');
    }
    mockGetById.mockResolvedValue({
      jobId: 'job-1',
      originalFileName: 'movie.mp4',
      fileSize: 1024,
      createdAt: 1,
      expiresAt: FUTURE_EXPIRES_AT,
      usage: consumed.record,
    });
  };

  const getUsed = async (): Promise<{ ai: number; noAi: number }> =>
    (await createUsageService().getUsage('USER#u1', 'free')).used;

  const callComplete = (): ReturnType<typeof POST> =>
    POST(createRequest({ uploadId: 'upload-1', parts: [{ PartNumber: 1, ETag: '"etag-1"' }] }), {
      params: Promise.resolve({ jobId: 'job-1' }),
    });

  it('異常系: CompleteMultipartUpload が失敗したら、数えた利用回数を戻す', async () => {
    await givenJobWithUsage();
    s3Send.mockRejectedValueOnce(new Error('complete failed'));

    const response = await callComplete();

    expect(response.status).toBe(500);
    expect(mockMarkUsageReleased).toHaveBeenCalledWith('job-1');
    expect(await getUsed()).toEqual({ ai: 0, noAi: 0 });
  });

  it('異常系: Batch 投入が失敗したら、数えた利用回数を戻す', async () => {
    await givenJobWithUsage();
    batchSend.mockRejectedValueOnce(new Error('submit failed'));

    expect((await callComplete()).status).toBe(500);

    expect(await getUsed()).toEqual({ ai: 0, noAi: 0 });
  });

  it('異常系: ジョブの更新が失敗したら、数えた利用回数を戻す', async () => {
    await givenJobWithUsage();
    mockUpdateBatchJobId.mockRejectedValueOnce(new Error('update failed'));

    expect((await callComplete()).status).toBe(500);

    expect(await getUsed()).toEqual({ ai: 0, noAi: 0 });
  });

  it('異常系: 戻し済みの印を先に付けられていたら、二重には戻さない', async () => {
    await givenJobWithUsage();
    mockMarkUsageReleased.mockResolvedValue(false);
    batchSend.mockRejectedValueOnce(new Error('submit failed'));

    await callComplete();

    expect(await getUsed()).toEqual({ ai: 0, noAi: 1 });
  });

  it('正常系: 成功したら利用回数は戻さない', async () => {
    await givenJobWithUsage();

    expect((await callComplete()).status).toBe(200);

    expect(mockMarkUsageReleased).not.toHaveBeenCalled();
    expect(await getUsed()).toEqual({ ai: 0, noAi: 1 });
  });

  const createRequest = (body: unknown): Request =>
    ({
      json: async () => body,
    }) as Request;

  it('正常系: マルチパート完了後にBatch投入し、ジョブをPROCESSINGに更新する', async () => {
    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [
          { PartNumber: 1, ETag: '"etag-1"' },
          { PartNumber: 2, ETag: '"etag-2"' },
        ],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );

    expect(response.status).toBe(200);
    expect(s3Send).toHaveBeenCalledTimes(1);
    expect(batchSend).toHaveBeenCalledTimes(1);
    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          jobDefinition: 'nagiyu-quick-clip-dev-small',
        }),
      })
    );
    expect(mockUpdateBatchJobId).toHaveBeenCalledWith('job-1', 'batch-job-1');
  });

  it('正常系: 小サイズ×長尺のジョブは尺軸でジョブ定義が昇格する', async () => {
    mockGetById.mockResolvedValueOnce({
      jobId: 'job-1',
      originalFileName: 'movie.mp4',
      fileSize: 1024,
      durationSec: 12000,
      createdAt: 1,
      expiresAt: FUTURE_EXPIRES_AT,
    });

    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );

    expect(response.status).toBe(200);
    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          jobDefinition: 'nagiyu-quick-clip-dev-xlarge',
        }),
      })
    );
  });

  it('正常系: 大容量ファイルではxlargeジョブ定義でBatch投入する', async () => {
    mockGetById.mockResolvedValueOnce({
      jobId: 'job-1',
      originalFileName: 'movie.mp4',
      fileSize: 9 * 1024 * 1024 * 1024,
      createdAt: 1,
      expiresAt: FUTURE_EXPIRES_AT,
    });

    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );

    expect(response.status).toBe(200);
    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          jobDefinition: 'nagiyu-quick-clip-dev-xlarge',
        }),
      })
    );
  });

  it('異常系: リクエストボディが不正な場合は400を返す', async () => {
    const response = await POST(
      createRequest({
        uploadId: '',
        parts: [],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      error: 'INVALID_REQUEST',
      message: 'リクエストが不正です',
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(batchSend).not.toHaveBeenCalled();
    expect(mockUpdateBatchJobId).not.toHaveBeenCalled();
  });

  it('異常系: ジョブが存在しない場合は404を返す', async () => {
    mockGetById.mockResolvedValueOnce(null);

    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'missing' }),
      }
    );
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({
      error: 'JOB_NOT_FOUND',
      message: '指定されたジョブが見つかりません',
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(batchSend).not.toHaveBeenCalled();
    expect(mockUpdateBatchJobId).not.toHaveBeenCalled();
  });

  it('異常系: 期限を過ぎたジョブは、削除前でも存在しない場合と同じ404を返し、投入しない', async () => {
    mockGetById.mockResolvedValueOnce({
      jobId: 'job-1',
      originalFileName: 'movie.mp4',
      fileSize: 100,
      createdAt: 1,
      expiresAt: PAST_EXPIRES_AT,
    });

    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(body).toEqual({
      error: 'JOB_NOT_FOUND',
      message: '指定されたジョブが見つかりません',
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(batchSend).not.toHaveBeenCalled();
    expect(mockUpdateBatchJobId).not.toHaveBeenCalled();
  });

  it('異常系: ジョブがPENDING以外の場合は409を返す', async () => {
    mockGetById.mockResolvedValueOnce({
      jobId: 'job-1',
      batchJobId: 'existing-batch-job-1',
      originalFileName: 'movie.mp4',
      fileSize: 1024,
      createdAt: 1,
      expiresAt: FUTURE_EXPIRES_AT,
    });

    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body).toEqual({
      error: 'JOB_NOT_PENDING',
      message: 'ジョブがアップロード完了可能な状態ではありません',
    });
    expect(s3Send).not.toHaveBeenCalled();
    expect(batchSend).not.toHaveBeenCalled();
    expect(mockUpdateBatchJobId).not.toHaveBeenCalled();
  });

  it('異常系: CompleteMultipartUpload失敗時は500を返す', async () => {
    const multipartError = new Error('complete failed');
    s3Send.mockRejectedValueOnce(multipartError);

    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'アップロード完了処理に失敗しました',
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '[Web API: アップロード完了処理エラー]',
      multipartError
    );
    expect(reportErrorEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceId: 'quick-clip',
        severity: 'error',
        title: 'Web API: アップロード完了処理エラー',
      })
    );
  });

  it('正常系: emotionFilter未指定時はBatch envにEMOTION_FILTER=anyが設定される', async () => {
    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );

    expect(response.status).toBe(200);
    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          containerOverrides: expect.objectContaining({
            environment: expect.arrayContaining([{ name: 'EMOTION_FILTER', value: 'any' }]),
          }),
        }),
      })
    );
  });

  it('正常系: emotionFilter指定時はBatch envに反映される', async () => {
    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
        emotionFilter: 'excite',
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );

    expect(response.status).toBe(200);
    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          containerOverrides: expect.objectContaining({
            environment: expect.arrayContaining([{ name: 'EMOTION_FILTER', value: 'excite' }]),
          }),
        }),
      })
    );
  });

  it('正常系: Batch envには起動ごとの値だけを渡し、ジョブ定義の値は上書きしない', async () => {
    await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );

    const command = batchSend.mock.calls[0][0] as {
      input: { containerOverrides: { environment: { name: string }[] } };
    };
    expect(command.input.containerOverrides.environment.map((entry) => entry.name)).toEqual([
      'BATCH_COMMAND',
      'JOB_ID',
      'EMOTION_FILTER',
      'EMOTION_SCORING_METHOD',
      'AI_ANALYSIS',
    ]);
  });

  it('正常系: ジョブ作成時に決めた AI 解析の有無を Batch env に引き継ぐ', async () => {
    mockGetById.mockResolvedValue({
      jobId: 'job-1',
      originalFileName: 'movie.mp4',
      fileSize: 1024,
      createdAt: 1,
      expiresAt: FUTURE_EXPIRES_AT,
      aiAnalysis: false,
    });

    await POST(
      createRequest({ uploadId: 'upload-1', parts: [{ PartNumber: 1, ETag: '"etag-1"' }] }),
      { params: Promise.resolve({ jobId: 'job-1' }) }
    );

    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          containerOverrides: expect.objectContaining({
            environment: expect.arrayContaining([{ name: 'AI_ANALYSIS', value: 'false' }]),
          }),
        }),
      })
    );
  });

  it('正常系: emotionScoringMethod未指定時はBatch envにEMOTION_SCORING_METHOD=responsesが設定される', async () => {
    await POST(
      createRequest({ uploadId: 'upload-1', parts: [{ PartNumber: 1, ETag: '"etag-1"' }] }),
      { params: Promise.resolve({ jobId: 'job-1' }) }
    );

    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          containerOverrides: expect.objectContaining({
            environment: expect.arrayContaining([
              { name: 'EMOTION_SCORING_METHOD', value: 'responses' },
            ]),
          }),
        }),
      })
    );
  });

  it('正常系: emotionScoringMethod指定時はBatch envに反映される', async () => {
    await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
        emotionScoringMethod: 'decisions',
      }),
      { params: Promise.resolve({ jobId: 'job-1' }) }
    );

    expect(batchSend).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          containerOverrides: expect.objectContaining({
            environment: expect.arrayContaining([
              { name: 'EMOTION_SCORING_METHOD', value: 'decisions' },
            ]),
          }),
        }),
      })
    );
  });

  it('異常系: 不正なemotionScoringMethodは400を返す', async () => {
    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
        emotionScoringMethod: 'invalid',
      }),
      { params: Promise.resolve({ jobId: 'job-1' }) }
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'INVALID_REQUEST',
      message: 'リクエストが不正です',
    });
    expect(batchSend).not.toHaveBeenCalled();
  });

  it('異常系: 不正なemotionFilterは400を返す', async () => {
    const response = await POST(
      createRequest({
        uploadId: 'upload-1',
        parts: [{ PartNumber: 1, ETag: '"etag-1"' }],
        emotionFilter: 'invalid',
      }),
      {
        params: Promise.resolve({ jobId: 'job-1' }),
      }
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({
      error: 'INVALID_REQUEST',
      message: 'リクエストが不正です',
    });
  });

  const createBrokenJsonRequest = (): Request =>
    ({
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    }) as unknown as Request;

  describe('不正なリクエストボディ', () => {
    const validBody = { uploadId: 'upload-1', parts: [{ PartNumber: 1, ETag: 'etag-1' }] };

    it.each([
      ['壊れた JSON', () => createBrokenJsonRequest()],
      ['null', () => createRequest(null)],
      ['配列', () => createRequest([validBody])],
      ['文字列', () => createRequest('upload-1')],
      ['uploadId が数値', () => createRequest({ ...validBody, uploadId: 1 })],
      ['parts が配列でない', () => createRequest({ ...validBody, parts: 'etag-1' })],
      ['parts の要素が null', () => createRequest({ ...validBody, parts: [null] })],
      [
        'PartNumber が文字列',
        () => createRequest({ ...validBody, parts: [{ PartNumber: '1', ETag: 'etag-1' }] }),
      ],
      ['ETag が数値', () => createRequest({ ...validBody, parts: [{ PartNumber: 1, ETag: 1 }] })],
      ['emotionFilter が数値', () => createRequest({ ...validBody, emotionFilter: 1 })],
      ['emotionFilter が null', () => createRequest({ ...validBody, emotionFilter: null })],
      [
        'emotionScoringMethod が null',
        () => createRequest({ ...validBody, emotionScoringMethod: null }),
      ],
    ])('異常系: %s の場合は 400 を返し、下流を呼ばない', async (_label, buildRequest) => {
      const response = await POST(buildRequest(), {
        params: Promise.resolve({ jobId: 'job-1' }),
      });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body).toEqual({
        error: 'INVALID_REQUEST',
        message: 'リクエストが不正です',
      });
      expect(mockGetById).not.toHaveBeenCalled();
      expect(s3Send).not.toHaveBeenCalled();
      expect(batchSend).not.toHaveBeenCalled();
      expect(mockUpdateBatchJobId).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });
  });
});
