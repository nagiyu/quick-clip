const mockS3Send = jest.fn();
const mockMkdir = jest.fn();
const mockStat = jest.fn();
const mockCreateWriteStream = jest.fn();
const mockCreateReadStream = jest.fn();
const mockPipeline = jest.fn();
const mockUpdateBatchStage = jest.fn();
const mockUpdateErrorMessage = jest.fn();
const mockUpdateAnalysisProgress = jest.fn();
const mockUpdateDurationSec = jest.fn();
const mockGetJob = jest.fn();
const mockReleaseForJob = jest.fn();
const mockSwitchToNoAiForJob = jest.fn();
const mockCreateMany = jest.fn();
const mockAggregate = jest.fn();
const mockMeasureDuration = jest.fn();
const mockAnalyzeMotion = jest.fn();
const mockAnalyzeVolume = jest.fn();
const mockTranscribe = jest.fn();
const mockGetScores = jest.fn();
const mockDecisionsGetScores = jest.fn();
const mockSpawn = jest.fn();
const mockPutObjectCommand = jest.fn().mockImplementation((input: unknown) => input);
const TEST_ERRORS = {
  NO_SUCH_KEY: { name: 'NoSuchKey', Code: 'NoSuchKey' } as const,
};
const DOWNLOAD_RETRY_COUNT = 600;
const DOWNLOAD_RETRY_INTERVAL_MS = 3000;

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({
    send: mockS3Send,
  })),
  GetObjectCommand: jest.fn().mockImplementation((input: unknown) => input),
  PutObjectCommand: mockPutObjectCommand,
}));

jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: jest.fn(() => ({})),
  },
}));

jest.mock('node:fs/promises', () => ({
  mkdir: mockMkdir,
  stat: mockStat,
}));

jest.mock('node:fs', () => ({
  createWriteStream: mockCreateWriteStream,
  createReadStream: mockCreateReadStream,
}));

jest.mock('node:stream/promises', () => ({
  pipeline: mockPipeline,
}));

jest.mock('node:child_process', () => ({
  spawn: mockSpawn,
}));

jest.mock('../../../src/repositories/factory.js', () => ({
  createJobRepository: jest.fn().mockImplementation(() => ({
    getById: jest.fn(),
    create: jest.fn(),
    updateBatchJobId: jest.fn(),
    updateBatchStage: jest.fn(),
    updateErrorMessage: jest.fn(),
  })),
  createHighlightRepository: jest.fn().mockImplementation(() => ({
    createMany: mockCreateMany,
  })),
  createUsageRepository: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('../../../src/libs/usage.service.js', () => ({
  UsageService: jest.fn().mockImplementation(() => ({
    releaseForJob: mockReleaseForJob,
    switchToNoAiForJob: mockSwitchToNoAiForJob,
  })),
}));

jest.mock('../../../src/libs/job.service.js', () => ({
  JobService: jest.fn().mockImplementation(() => ({
    updateBatchStage: mockUpdateBatchStage,
    updateErrorMessage: mockUpdateErrorMessage,
    updateAnalysisProgress: mockUpdateAnalysisProgress,
    updateDurationSec: mockUpdateDurationSec,
    getJob: mockGetJob,
  })),
}));

jest.mock('../../../src/libs/highlight-aggregation.service.js', () => ({
  HighlightAggregationService: jest.fn().mockImplementation(() => ({
    aggregate: mockAggregate,
  })),
}));

jest.mock('../../../src/libs/motion-highlight.service.js', () => ({
  MotionHighlightService: jest.fn().mockImplementation(() => ({
    analyzeMotion: mockAnalyzeMotion,
  })),
}));

jest.mock('../../../src/libs/volume-highlight.service.js', () => ({
  VolumeHighlightService: jest.fn().mockImplementation(() => ({
    analyzeVolume: mockAnalyzeVolume,
  })),
}));

jest.mock('../../../src/libs/ffmpeg-video-analyzer.js', () => ({
  FfmpegVideoAnalyzer: jest.fn().mockImplementation(() => ({
    measureDuration: mockMeasureDuration,
  })),
}));

jest.mock('../../../src/libs/openai-client.js', () => ({
  createOpenAIClient: jest.fn().mockReturnValue({}),
}));

jest.mock('../../../src/libs/transcription.service.js', () => ({
  TranscriptionService: jest.fn().mockImplementation(() => ({
    transcribe: mockTranscribe,
  })),
}));

jest.mock('../../../src/libs/emotion-highlight.service.js', () => ({
  EmotionHighlightService: jest.fn().mockImplementation(() => ({
    getScores: mockGetScores,
  })),
}));

jest.mock('../../../src/libs/decisions-emotion-highlight.service.js', () => ({
  DecisionsEmotionHighlightService: jest.fn().mockImplementation(() => ({
    getScores: mockDecisionsGetScores,
  })),
}));

import { createErrorEventWriter, resetErrorEventWriter } from '@nagiyu/aws';
import type { InMemoryErrorEventWriter } from '@nagiyu/aws';
import {
  runQuickClipBatch,
  type QuickClipBatchRunInput,
} from '../../../src/libs/quick-clip-batch-runner.js';

const input: QuickClipBatchRunInput = {
  command: 'extract',
  jobId: 'job-1',
  tableName: 'table',
  bucketName: 'bucket',
  awsRegion: 'ap-northeast-1',
};

const JOB_EXPIRES_AT = 1234567890;

describe('runQuickClipBatch', () => {
  afterEach(() => {
    delete process.env.USE_IN_MEMORY_DB;
    delete process.env.ERROR_EVENTS_TABLE_NAME;
    resetErrorEventWriter();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();

    // レポーターは実物を通し、書き込み先の in-memory ライターで報告内容を確かめる
    process.env.USE_IN_MEMORY_DB = 'true';
    process.env.ERROR_EVENTS_TABLE_NAME = 'test-error-events';
    resetErrorEventWriter();

    mockMkdir.mockResolvedValue(undefined);
    mockStat.mockResolvedValue({ size: 10 * 1024 * 1024 });
    mockCreateWriteStream.mockReturnValue({} as NodeJS.WritableStream);
    mockCreateReadStream.mockReturnValue({} as NodeJS.ReadableStream);
    mockPipeline.mockResolvedValue(undefined);
    mockCreateMany.mockResolvedValue(undefined);
    mockAggregate.mockReturnValue([]);
    mockMeasureDuration.mockResolvedValue({ durationSec: 120, measured: true });
    mockAnalyzeMotion.mockResolvedValue([]);
    mockAnalyzeVolume.mockResolvedValue([]);
    mockUpdateBatchStage.mockResolvedValue(undefined);
    mockUpdateErrorMessage.mockResolvedValue(undefined);
    mockUpdateAnalysisProgress.mockResolvedValue(undefined);
    mockUpdateDurationSec.mockResolvedValue(undefined);
    mockGetJob.mockResolvedValue({ expiresAt: JOB_EXPIRES_AT });
    mockReleaseForJob.mockResolvedValue(undefined);
    mockSwitchToNoAiForJob.mockResolvedValue(undefined);
    mockTranscribe.mockResolvedValue([]);
    mockGetScores.mockResolvedValue([]);
    mockDecisionsGetScores.mockResolvedValue([]);
    mockSpawn.mockImplementation(() => ({
      stderr: { on: jest.fn() },
      on: jest.fn().mockImplementation((event: string, handler: (code: number) => void) => {
        if (event === 'close') {
          handler(0);
        }
      }),
    }));
  });

  it('analyzeMotion と analyzeVolume に duration が渡されること', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockMeasureDuration.mockResolvedValue({ durationSec: 1200, measured: true });

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    expect(mockAnalyzeMotion).toHaveBeenCalledWith('/tmp/quick-clip/job-1/input.mp4', 1200);
    expect(mockAnalyzeVolume).toHaveBeenCalledWith('/tmp/quick-clip/job-1/input.mp4', 1200);
  });

  it('計った実際の長さをジョブの durationSec に書き戻す', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockMeasureDuration.mockResolvedValue({ durationSec: 1234.5, measured: true });

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    expect(mockUpdateDurationSec).toHaveBeenCalledWith('job-1', 1234.5);
  });

  it('長さを読めず仮の値になったときは、解析には使うが保存しない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockMeasureDuration.mockResolvedValue({ durationSec: 10, measured: false });

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    expect(mockAnalyzeMotion).toHaveBeenCalledWith('/tmp/quick-clip/job-1/input.mp4', 10);
    expect(mockUpdateDurationSec).not.toHaveBeenCalled();
  });

  it('NoSuchKey が一時的に発生してもリトライで取得できれば処理を継続する', async () => {
    jest.useFakeTimers();
    mockS3Send.mockRejectedValueOnce(TEST_ERRORS.NO_SUCH_KEY).mockResolvedValueOnce({
      Body: {
        pipe: jest.fn(),
      },
    });

    const runPromise = runQuickClipBatch(input);
    await jest.advanceTimersByTimeAsync(3000);
    await expect(runPromise).resolves.toBeUndefined();

    expect(mockS3Send).toHaveBeenCalledTimes(2);
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'downloading');
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'analyzing');
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'clipping');
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'aggregating');
    expect(mockUpdateErrorMessage).not.toHaveBeenCalled();
    expect(mockMeasureDuration).toHaveBeenCalledWith('/tmp/quick-clip/job-1/input.mp4');
    expect(mockAggregate).toHaveBeenCalledWith([], [], 120);
  });

  it('NoSuchKey が解消しない場合は errorMessage を記録する', async () => {
    jest.useFakeTimers();
    mockS3Send.mockRejectedValue(TEST_ERRORS.NO_SUCH_KEY);

    const assertion = expect(runQuickClipBatch(input)).rejects.toThrow(
      'アップロード済みの動画ファイルが見つかりません: uploads/job-1/input.mp4'
    );
    await jest.advanceTimersByTimeAsync((DOWNLOAD_RETRY_COUNT - 1) * DOWNLOAD_RETRY_INTERVAL_MS);
    await assertion;

    expect(mockS3Send).toHaveBeenCalledTimes(DOWNLOAD_RETRY_COUNT);
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'downloading');
    expect(mockUpdateErrorMessage).toHaveBeenCalledWith(
      'job-1',
      'アップロード済みの動画ファイルが見つかりません: uploads/job-1/input.mp4'
    );
    expect(mockReleaseForJob).toHaveBeenCalledTimes(1);
    const reported = (createErrorEventWriter() as InMemoryErrorEventWriter).getRecords();
    expect(reported).toEqual([
      expect.objectContaining({
        serviceId: 'quick-clip',
        severity: 'error',
        title: 'QuickClip 抽出処理が失敗しました',
        message: 'アップロード済みの動画ファイルが見つかりません: uploads/job-1/input.mp4',
      }),
    ]);
    expect(JSON.parse(reported[0].context)).toEqual({
      jobId: 'job-1',
      command: 'extract',
      errorName: 'Error',
      errorMessage: 'アップロード済みの動画ファイルが見つかりません: uploads/job-1/input.mp4',
      errorStack: expect.any(String),
    });
  });

  it('処理が失敗したら、ジョブで数えた利用回数を戻す', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockAnalyzeMotion.mockRejectedValue(new Error('解析に失敗'));
    const job = {
      expiresAt: JOB_EXPIRES_AT,
      usage: { subject: 'USER#u1', month: '202611', kind: 'ai' },
    };
    mockGetJob.mockResolvedValue(job);

    await expect(runQuickClipBatch(input)).rejects.toThrow('解析に失敗');

    expect(mockReleaseForJob).toHaveBeenCalledWith(job, expect.anything());
  });

  it('利用回数を戻せなくても、元の失敗を投げ、戻せなかったことを warning で報告する', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockAnalyzeMotion.mockRejectedValue(new Error('解析に失敗'));
    mockReleaseForJob.mockRejectedValue(new Error('戻せない'));

    await expect(runQuickClipBatch(input)).rejects.toThrow('解析に失敗');

    const reported = (createErrorEventWriter() as InMemoryErrorEventWriter).getRecords();
    expect(reported.map((record) => [record.severity, record.title])).toEqual([
      ['warning', 'QuickClip 利用回数を整えられませんでした'],
      ['error', 'QuickClip 抽出処理が失敗しました'],
    ]);
  });

  it('実際の長さがジョブの上限を超えていたら、文字起こしより前に止めて失敗にし、回数を戻す', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockMeasureDuration.mockResolvedValue({ durationSec: 3601, measured: true });
    mockGetJob.mockResolvedValue({ expiresAt: JOB_EXPIRES_AT, maxDurationSec: 3600 });

    await expect(
      runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' })
    ).resolves.toBeUndefined();

    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(mockAnalyzeMotion).not.toHaveBeenCalled();
    expect(mockUpdateErrorMessage).toHaveBeenCalledWith(
      'job-1',
      '動画の長さがご利用の上限を超えているため、処理できませんでした'
    );
    expect(mockReleaseForJob).toHaveBeenCalledTimes(1);
    expect(mockCreateMany).not.toHaveBeenCalled();
    // 利用者側の上限による失敗は障害として報告しない
    expect((createErrorEventWriter() as InMemoryErrorEventWriter).getRecords()).toEqual([]);
  });

  it('実際の長さが上限ちょうどなら処理を続ける。上限の記録が無いジョブも続ける', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockMeasureDuration.mockResolvedValue({ durationSec: 3600, measured: true });
    mockGetJob.mockResolvedValue({ expiresAt: JOB_EXPIRES_AT, maxDurationSec: 3600 });

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();
    expect(mockCreateMany).toHaveBeenCalledTimes(1);

    mockGetJob.mockResolvedValue({ expiresAt: JOB_EXPIRES_AT });
    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();
    expect(mockCreateMany).toHaveBeenCalledTimes(2);
  });

  it('AI 解析なしのジョブは、API キーがあっても文字起こしと感情分析を行わない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });

    await expect(
      runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key', aiAnalysis: false })
    ).resolves.toBeUndefined();

    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(mockGetScores).not.toHaveBeenCalled();
    expect(mockUpdateAnalysisProgress).toHaveBeenCalledWith('job-1', {
      motion: { status: 'in_progress' },
      volume: { status: 'in_progress' },
    });
  });

  it('aiAnalysis を渡さない場合は、API キーがあれば文字起こしを行う', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });

    await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

    expect(mockTranscribe).toHaveBeenCalledTimes(1);
  });

  it('AI 解析が成功したジョブは付け替えない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockResolvedValue([{ start: 1, end: 3, text: 'やばい' }]);
    mockGetScores.mockResolvedValue([{ second: 1, score: 0.9, dominantEmotion: 'excite' }]);

    await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

    expect(mockSwitchToNoAiForJob).not.toHaveBeenCalled();
  });

  it('API キーが無くて AI 解析ができなかったジョブは、AI 解析なしへ付け替える', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });

    await runQuickClipBatch(input);

    expect(mockSwitchToNoAiForJob).toHaveBeenCalledTimes(1);
    expect(mockReleaseForJob).not.toHaveBeenCalled();
  });

  it('文字起こしが失敗したジョブは付け替える', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockRejectedValue(new Error('文字起こし失敗'));

    await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

    expect(mockSwitchToNoAiForJob).toHaveBeenCalledTimes(1);
  });

  it('感情分析が失敗したジョブは付け替える', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockResolvedValue([{ start: 1, end: 3, text: 'やばい' }]);
    mockGetScores.mockRejectedValue(new Error('感情分析失敗'));

    await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

    expect(mockSwitchToNoAiForJob).toHaveBeenCalledTimes(1);
  });

  it('付け替えに失敗しても処理は成功し、warning で報告する', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockSwitchToNoAiForJob.mockRejectedValue(new Error('付け替え失敗'));

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    const reported = (createErrorEventWriter() as InMemoryErrorEventWriter).getRecords();
    expect(reported.map((record) => [record.severity, record.title])).toEqual([
      ['warning', 'QuickClip 利用回数を整えられませんでした'],
    ]);
  });

  it('ジョブの記録が AI 解析なしなら、環境変数が AI 解析ありでも文字起こしを行わない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockGetJob.mockResolvedValue({ expiresAt: JOB_EXPIRES_AT, aiAnalysis: false });

    await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key', aiAnalysis: true });

    expect(mockTranscribe).not.toHaveBeenCalled();
  });

  it('失敗時は、エラーメッセージの記録より先に回数を戻す', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockAnalyzeMotion.mockRejectedValue(new Error('解析に失敗'));
    const order: string[] = [];
    mockReleaseForJob.mockImplementation(async () => {
      order.push('release');
    });
    mockUpdateErrorMessage.mockImplementation(async () => {
      order.push('error-message');
    });

    await expect(runQuickClipBatch(input)).rejects.toThrow('解析に失敗');

    expect(order).toEqual(['release', 'error-message']);
  });

  it('extract コマンドで生成する見どころは clipStatus を GENERATED で保存する', async () => {
    mockS3Send.mockResolvedValue({
      Body: {
        pipe: jest.fn(),
      },
    });
    mockAnalyzeMotion.mockResolvedValue([{ second: 1, score: 100 }]);
    mockAnalyzeVolume.mockResolvedValue([{ second: 5, score: 90 }]);
    mockAggregate.mockReturnValue([
      { startSec: 5, endSec: 8, source: 'volume' },
      { startSec: 1, endSec: 3, source: 'motion' },
    ]);

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    expect(mockCreateMany).toHaveBeenCalledTimes(1);
    expect(mockCreateMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          jobId: 'job-1',
          startSec: 1,
          endSec: 3,
          order: 1,
          source: 'motion',
          status: 'unconfirmed',
          clipStatus: 'GENERATED',
          expiresAt: JOB_EXPIRES_AT,
        }),
        expect.objectContaining({
          jobId: 'job-1',
          startSec: 5,
          endSec: 8,
          order: 2,
          source: 'volume',
          status: 'unconfirmed',
          clipStatus: 'GENERATED',
          expiresAt: JOB_EXPIRES_AT,
        }),
      ])
    );
    expect(mockAggregate).toHaveBeenCalledWith(
      [{ second: 1, score: 100 }],
      [{ second: 5, score: 90 }],
      120
    );
  });

  it('clipping ステージで全ハイライトが切り出され S3 にアップロードされること', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockAggregate.mockReturnValue([
      { startSec: 0, endSec: 5, source: 'motion' },
      { startSec: 10, endSec: 15, source: 'volume' },
    ]);

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'clipping');
    expect(mockSpawn).toHaveBeenCalledTimes(2);
    expect(mockSpawn).toHaveBeenCalledWith('ffmpeg', [
      '-hide_banner',
      '-ss',
      '0',
      '-t',
      '5',
      '-i',
      '/tmp/quick-clip/job-1/input.mp4',
      '-c',
      'copy',
      '-y',
      expect.stringContaining('/tmp/quick-clip/job-1/clips/'),
    ]);
    expect(mockSpawn).toHaveBeenCalledWith('ffmpeg', [
      '-hide_banner',
      '-ss',
      '10',
      '-t',
      '5',
      '-i',
      '/tmp/quick-clip/job-1/input.mp4',
      '-c',
      'copy',
      '-y',
      expect.stringContaining('/tmp/quick-clip/job-1/clips/'),
    ]);
    expect(mockPutObjectCommand).toHaveBeenCalledTimes(2);
    expect(mockPutObjectCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        Bucket: 'bucket',
        Key: expect.stringMatching(/^outputs\/job-1\/clips\/.+\.mp4$/),
      })
    );
    expect(mockCreateMany).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ clipStatus: 'GENERATED' })])
    );
  });

  it('openAiApiKey が指定された場合、感情分析を実行して aggregate に emotionScores を渡す', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockResolvedValue([{ start: 1.0, end: 3.0, text: 'やばい！' }]);
    mockGetScores.mockResolvedValue([{ second: 1, score: 0.9, dominantEmotion: 'excite' }]);
    mockAggregate.mockReturnValue([
      { startSec: 0, endSec: 11, score: 0.9, source: 'emotion', dominantEmotion: 'excite' },
    ]);

    const inputWithKey: QuickClipBatchRunInput = {
      ...input,
      openAiApiKey: 'sk-test-key',
      emotionFilter: 'excite',
    };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    expect(mockTranscribe).toHaveBeenCalledWith(
      '/tmp/quick-clip/job-1/input.mp4',
      expect.any(Function)
    );
    expect(mockGetScores).toHaveBeenCalledWith(
      [{ start: 1.0, end: 3.0, text: 'やばい！' }],
      'excite',
      expect.any(Function)
    );
    expect(mockAggregate).toHaveBeenCalledWith([], [], 120, [
      { second: 1, score: 0.9, dominantEmotion: 'excite' },
    ]);
    expect(mockCreateMany).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'emotion',
          dominantEmotion: 'excite',
          status: 'unconfirmed',
          clipStatus: 'GENERATED',
          expiresAt: JOB_EXPIRES_AT,
        }),
      ])
    );
  });

  describe('Decisions 方式の影の実行', () => {
    const responsesScores = [{ second: 1, score: 0.9, dominantEmotion: 'excite' }];
    const decisionsScores = [{ second: 5, score: 0.8, dominantEmotion: 'laugh' }];
    const segments = [{ start: 1.0, end: 3.0, text: 'やばい！' }];

    beforeEach(() => {
      mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
      mockTranscribe.mockResolvedValue(segments);
      mockGetScores.mockResolvedValue(responsesScores);
      mockDecisionsGetScores.mockResolvedValue(decisionsScores);
      mockAggregate.mockImplementation(
        (
          _motion: unknown,
          _volume: unknown,
          _duration: number,
          emotion?: typeof responsesScores
        ) =>
          emotion
            ? [
                {
                  startSec: emotion[0].second,
                  endSec: emotion[0].second + 10,
                  score: emotion[0].score,
                  source: 'emotion',
                  dominantEmotion: emotion[0].dominantEmotion,
                },
              ]
            : []
      );
    });

    it('両方の方式を同じ segments に対して走らせ、進捗は今の方式だけが報告する', async () => {
      await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

      expect(mockGetScores).toHaveBeenCalledWith(segments, 'any', expect.any(Function));
      expect(mockDecisionsGetScores).toHaveBeenCalledTimes(1);
      expect(mockDecisionsGetScores).toHaveBeenCalledWith(segments, 'any');
    });

    it('見どころには今の方式の結果だけを保存する', async () => {
      await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

      const saved = mockCreateMany.mock.calls[0][0] as { startSec: number }[];
      expect(saved.map((h) => h.startSec)).toEqual([1]);
    });

    it('影が失敗しても結果・進捗・報告は変わらず、警告のログだけを残す', async () => {
      mockDecisionsGetScores.mockRejectedValue(new Error('decisions 失敗'));
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      await expect(
        runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' })
      ).resolves.toBeUndefined();

      const saved = mockCreateMany.mock.calls[0][0] as { startSec: number }[];
      expect(saved.map((h) => h.startSec)).toEqual([1]);
      expect(mockSwitchToNoAiForJob).not.toHaveBeenCalled();
      const progresses = mockUpdateAnalysisProgress.mock.calls.map((call) => call[1]);
      expect(progresses[progresses.length - 1]?.emotionScoring).toEqual({ status: 'done' });
      expect(progresses.some((p) => p.emotionScoring?.status === 'failed')).toBe(false);
      expect((createErrorEventWriter() as InMemoryErrorEventWriter).getRecords()).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Decisions 方式の感情分析に失敗しました'),
        expect.any(Error)
      );
      warn.mockRestore();
    });

    it('今の方式が失敗しても影は最後まで走り、比較ログが出る', async () => {
      mockGetScores.mockRejectedValue(new Error('responses 失敗'));
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);

      await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

      expect(mockDecisionsGetScores).toHaveBeenCalledTimes(1);
      expect(mockSwitchToNoAiForJob).toHaveBeenCalledTimes(1);
      const lines = info.mock.calls.map((call) => String(call[0]));
      expect(lines.some((l) => l.includes('method=decisions'))).toBe(true);
      warn.mockRestore();
      info.mockRestore();
    });

    it('両方の見どころを jobId と方式つきの 1 行ずつ比較ログに出す', async () => {
      const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);

      await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

      const lines = info.mock.calls.map((call) => String(call[0]));
      const responsesLines = lines.filter((l) => l.includes('method=responses'));
      const decisionsLines = lines.filter((l) => l.includes('method=decisions'));
      expect(responsesLines).toHaveLength(1);
      expect(decisionsLines).toHaveLength(1);
      expect(responsesLines[0]).toContain('jobId=job-1');
      expect(responsesLines[0]).toContain(
        JSON.stringify([{ startSec: 1, endSec: 11, source: 'emotion', dominantEmotion: 'excite' }])
      );
      expect(decisionsLines[0]).toContain('jobId=job-1');
      expect(decisionsLines[0]).toContain(
        JSON.stringify([{ startSec: 5, endSec: 15, source: 'emotion', dominantEmotion: 'laugh' }])
      );
      info.mockRestore();
    });

    it('影の結果が空なら感情なしの集約で比較ログを出す', async () => {
      mockDecisionsGetScores.mockResolvedValue([]);

      await runQuickClipBatch({ ...input, openAiApiKey: 'sk-test-key' });

      expect(mockAggregate).toHaveBeenCalledWith([], [], 120);
    });
  });

  it('openAiApiKey が指定されても transcribe が空配列を返した場合、getScores は呼ばれない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockResolvedValue([]);

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    expect(mockGetScores).not.toHaveBeenCalled();
    expect(mockAggregate).toHaveBeenCalledWith([], [], 120);
  });

  it('感情分析が失敗した場合は graceful degradation で motion・volume のみで処理を継続する', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockRejectedValue(new Error('transcription failed'));

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    expect(mockAggregate).toHaveBeenCalledWith([], [], 120);
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'clipping');
    expect(mockUpdateBatchStage).toHaveBeenCalledWith('job-1', 'aggregating');
    expect(mockUpdateErrorMessage).not.toHaveBeenCalled();
  });

  it('感情分析の getScores が失敗した場合は reportErrorEvent を warning で呼びつつ処理を継続する', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockResolvedValue([{ start: 1.0, end: 3.0, text: 'やばい！' }]);
    mockGetScores.mockRejectedValue(new Error('emotion api failed'));

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    const reported = (createErrorEventWriter() as InMemoryErrorEventWriter).getRecords();
    expect(reported).toEqual([
      expect.objectContaining({
        serviceId: 'quick-clip',
        severity: 'warning',
        message: 'emotion api failed',
      }),
    ]);
    expect(JSON.parse(reported[0].context)).toEqual({
      jobId: 'job-1',
      stage: 'emotionScoring',
      errorName: 'Error',
      errorMessage: 'emotion api failed',
      errorStack: expect.stringContaining('emotion api failed'),
    });
    expect(mockUpdateErrorMessage).not.toHaveBeenCalled();
  });

  it('openAiApiKey がない場合、初期進捗は motion・volume のみで設定される', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    expect(mockUpdateAnalysisProgress).toHaveBeenCalledWith('job-1', {
      motion: { status: 'in_progress' },
      volume: { status: 'in_progress' },
    });
    expect(mockUpdateAnalysisProgress).toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({
        motion: { status: 'done' },
      })
    );
    expect(mockUpdateAnalysisProgress).toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({
        volume: { status: 'done' },
      })
    );
  });

  it('openAiApiKey が指定された場合、初期進捗に transcription が含まれる', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    expect(mockUpdateAnalysisProgress).toHaveBeenCalledWith('job-1', {
      motion: { status: 'in_progress' },
      volume: { status: 'in_progress' },
      transcription: { status: 'in_progress' },
    });
  });

  it('文字起こし失敗時は transcription の status が failed になる', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockRejectedValue(new Error('transcription failed'));

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    const calls = mockUpdateAnalysisProgress.mock.calls as Array<[string, unknown]>;
    const failCall = calls.find(
      ([, p]) =>
        typeof p === 'object' &&
        p !== null &&
        (p as Record<string, unknown>).transcription !== undefined &&
        (p as Record<string, { status: string }>).transcription.status === 'failed'
    );
    expect(failCall).toBeDefined();
  });

  it('transcript 保存: segments が1件以上の場合、transcript.json を S3 に PutObject する', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    const segments = [{ start: 0.0, end: 3.5, text: 'やばい！' }];
    mockTranscribe.mockResolvedValue(segments);

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    // PutObjectCommand がクリップ用と transcript 用で呼ばれていること
    const transcriptCall = (
      mockPutObjectCommand.mock.calls as Array<[Record<string, unknown>]>
    ).find(
      ([args]) => typeof args.Key === 'string' && args.Key === `outputs/job-1/transcript.json`
    );
    expect(transcriptCall).toBeDefined();
    expect(transcriptCall?.[0]).toMatchObject({
      Bucket: 'bucket',
      Key: 'outputs/job-1/transcript.json',
      Body: JSON.stringify(segments),
      ContentType: 'application/json',
    });
  });

  it('transcript 保存: segments が 0 件の場合、transcript.json を S3 に保存しない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });
    mockTranscribe.mockResolvedValue([]);

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();

    const transcriptCall = (
      mockPutObjectCommand.mock.calls as Array<[Record<string, unknown>]>
    ).find(
      ([args]) => typeof args.Key === 'string' && args.Key === `outputs/job-1/transcript.json`
    );
    expect(transcriptCall).toBeUndefined();
  });

  it('transcript 保存: openAiApiKey が未指定の場合、transcript.json を保存しない', async () => {
    mockS3Send.mockResolvedValue({ Body: { pipe: jest.fn() } });

    await expect(runQuickClipBatch(input)).resolves.toBeUndefined();

    const transcriptCall = (
      mockPutObjectCommand.mock.calls as Array<[Record<string, unknown>]>
    ).find(
      ([args]) => typeof args.Key === 'string' && args.Key === `outputs/job-1/transcript.json`
    );
    expect(transcriptCall).toBeUndefined();
  });

  it('transcript 保存: S3 保存が失敗しても抽出処理全体は成功する', async () => {
    // ダウンロード成功、クリップ S3 PUT 成功、transcript PUT だけ失敗させる
    // PutObjectCommand は mockPutObjectCommand でモックしており、引数を返す
    // sendに渡るのはそのモックの戻り値（inputそのもの）なので Key で判定可能
    mockS3Send.mockImplementation(async (cmd: unknown) => {
      const command = cmd as Record<string, unknown>;
      const key = command.Key as string | undefined;
      if (key !== undefined && key.endsWith('transcript.json')) {
        throw new Error('S3 保存失敗');
      }
      // ダウンロード用（Body付き）またはクリップ PUT 用
      return { Body: { pipe: jest.fn() } };
    });
    const segments = [{ start: 0.0, end: 3.5, text: 'テスト' }];
    mockTranscribe.mockResolvedValue(segments);

    const inputWithKey: QuickClipBatchRunInput = { ...input, openAiApiKey: 'sk-test-key' };
    // transcript 保存失敗でも全体は resolve する
    await expect(runQuickClipBatch(inputWithKey)).resolves.toBeUndefined();
    // エラーメッセージは記録されない
    expect(mockUpdateErrorMessage).not.toHaveBeenCalled();
  });
});
