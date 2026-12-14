import { createErrorReporter, getDynamoDBDocumentClient, getS3Client } from '@nagiyu/aws';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HighlightAggregationService } from './highlight-aggregation.service.js';
import { JobService } from './job.service.js';
import type { AnalysisProgress, BatchStage, Highlight, Job } from '../types.js';
import type { EmotionFilter, EmotionHighlightScore } from './highlight-extractor.service.js';
import { FfmpegVideoAnalyzer } from './ffmpeg-video-analyzer.js';
import { MotionHighlightService } from './motion-highlight.service.js';
import { VolumeHighlightService } from './volume-highlight.service.js';
import { createHighlightRepository, createJobRepository } from '../repositories/factory.js';
import { createOpenAIClient } from './openai-client.js';
import { TranscriptionService } from './transcription.service.js';
import type { TranscriptSegment } from './transcription.service.js';
import { EmotionHighlightService } from './emotion-highlight.service.js';
import { DecisionsEmotionHighlightService } from './decisions-emotion-highlight.service.js';
import { sleep, toErrorMessage } from '@nagiyu/common';
import { createUsageRepository } from '../repositories/factory.js';
import { UsageService } from './usage.service.js';
import { DOMAIN_ERROR_MESSAGES } from './domain-error-messages.js';

/** Batch 実行コマンド種別。 */
export type QuickClipBatchCommand = 'extract';

/** quick-clip batch 実行に必要な入力。環境変数の解釈は呼び出し側で行う。 */
export type QuickClipBatchRunInput = {
  command: QuickClipBatchCommand;
  /** ジョブID（英数字・アンダースコア・ハイフンのみ許可）。 */
  jobId: string;
  tableName: string;
  bucketName: string;
  awsRegion: string;
  /** OpenAI API キー（未設定時は文字起こし・感情分析をスキップ）。 */
  openAiApiKey?: string;
  /** AI 解析 (文字起こし + 感情分析) を行うか（未指定時は行う）。 */
  aiAnalysis?: boolean;
  /** 感情フィルター（未指定時は 'any'）。 */
  emotionFilter?: EmotionFilter;
};

const ERROR_MESSAGES = {
  DOWNLOAD_FAILED: '動画ファイルのダウンロードに失敗しました',
  SOURCE_VIDEO_NOT_FOUND: (sourceVideoKey: string): string =>
    `アップロード済みの動画ファイルが見つかりません: ${sourceVideoKey}`,
  CLIP_SPLIT_FAILED: 'クリップ分割に失敗しました',
  JOB_NOT_FOUND: (jobId: string): string => `ジョブが見つかりません: ${jobId}`,
} as const;

/**
 * 実際の動画の長さがジョブに記録された上限を超えたことを表す。
 * 利用者の都合による失敗のため、障害としては報告しない。
 */
class DurationLimitExceededError extends Error {
  constructor() {
    super(DOMAIN_ERROR_MESSAGES.DURATION_LIMIT_EXCEEDED);
    this.name = 'DurationLimitExceededError';
  }
}

const errorReporter = createErrorReporter({ serviceId: 'quick-clip' });

const VIDEO_INPUT_PATH = (jobId: string): string => `/tmp/quick-clip/${jobId}/input.mp4`;
const SOURCE_VIDEO_KEY = (jobId: string): string => `uploads/${jobId}/input.mp4`;
const CLIP_OUTPUT_KEY = (jobId: string, highlightId: string): string =>
  `outputs/${jobId}/clips/${highlightId}.mp4`;
const TRANSCRIPT_OUTPUT_KEY = (jobId: string): string => `outputs/${jobId}/transcript.json`;
const CLIP_OUTPUT_PATH = (jobId: string, highlightId: string): string =>
  `/tmp/quick-clip/${jobId}/clips/${highlightId}.mp4`;
const DOWNLOAD_RETRY_INTERVAL_MS = 3000;
const DOWNLOAD_RETRY_TIMEOUT_MS = 30 * 60 * 1000;
const DOWNLOAD_RETRY_COUNT = Math.floor(DOWNLOAD_RETRY_TIMEOUT_MS / DOWNLOAD_RETRY_INTERVAL_MS);

type S3Error = {
  name?: string;
  Code?: string;
};

type ErrorWithCause = Error & { cause?: unknown };

const isNoSuchKeyError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const s3Error = error as S3Error;
  return s3Error.name === 'NoSuchKey' || s3Error.Code === 'NoSuchKey';
};

const downloadSourceVideo = async (
  bucketName: string,
  jobId: string,
  localPath: string,
  awsRegion: string
): Promise<void> => {
  const s3Client = getS3Client(awsRegion);
  const sourceVideoKey = SOURCE_VIDEO_KEY(jobId);

  for (let retryCount = 1; retryCount <= DOWNLOAD_RETRY_COUNT; retryCount += 1) {
    try {
      const response = await s3Client.send(
        new GetObjectCommand({
          Bucket: bucketName,
          Key: sourceVideoKey,
        })
      );

      if (!response.Body) {
        throw new Error(ERROR_MESSAGES.DOWNLOAD_FAILED);
      }

      await mkdir(dirname(localPath), { recursive: true });
      await pipeline(response.Body as NodeJS.ReadableStream, createWriteStream(localPath));
      return;
    } catch (error) {
      if (isNoSuchKeyError(error)) {
        if (retryCount === DOWNLOAD_RETRY_COUNT) {
          const missingSourceError = new Error(
            ERROR_MESSAGES.SOURCE_VIDEO_NOT_FOUND(sourceVideoKey)
          ) as ErrorWithCause;
          missingSourceError.cause = error;
          throw missingSourceError;
        }
        console.info(
          `[downloadSourceVideo] NoSuchKey リトライ: ${retryCount}/${DOWNLOAD_RETRY_COUNT} key=${sourceVideoKey}`
        );
        await sleep(DOWNLOAD_RETRY_INTERVAL_MS);
        continue;
      }

      const message = toErrorMessage(error);
      const downloadError = new Error(
        `${ERROR_MESSAGES.DOWNLOAD_FAILED}: ${message}`
      ) as ErrorWithCause;
      downloadError.cause = error;
      throw downloadError;
    }
  }
};

const persistHighlights = async (
  jobId: string,
  highlights: Highlight[],
  expiresAt: number,
  tableName: string,
  awsRegion: string
): Promise<void> => {
  const docClient = getDynamoDBDocumentClient(awsRegion);
  const repo = createHighlightRepository(docClient, tableName);
  await repo.createMany(
    highlights.map((highlight) => ({
      ...highlight,
      jobId,
      expiresAt,
      status: 'unconfirmed',
      clipStatus: 'GENERATED',
    }))
  );
};

const generateClips = async (
  jobId: string,
  localVideoPath: string,
  highlights: Highlight[],
  bucketName: string,
  awsRegion: string
): Promise<void> => {
  console.info(`[generateClips] 開始: jobId=${jobId} count=${highlights.length}`);
  const s3Client = getS3Client(awsRegion);

  await Promise.all(
    highlights.map(async (highlight) => {
      const outputPath = CLIP_OUTPUT_PATH(jobId, highlight.highlightId);
      const duration = Math.max(0, highlight.endSec - highlight.startSec);

      await mkdir(dirname(outputPath), { recursive: true });

      await new Promise<void>((resolve, reject) => {
        const ffmpeg = spawn('ffmpeg', [
          '-hide_banner',
          '-ss',
          String(highlight.startSec),
          '-t',
          String(duration),
          '-i',
          localVideoPath,
          '-c',
          'copy',
          '-y',
          outputPath,
        ]);
        let stderr = '';
        ffmpeg.stderr.on('data', (chunk) => {
          stderr += chunk.toString();
        });
        ffmpeg.on('error', (error) => {
          reject(new Error(`${ERROR_MESSAGES.CLIP_SPLIT_FAILED}: ${error.message}`));
        });
        ffmpeg.on('close', (code) => {
          if (code === 0) {
            resolve();
            return;
          }
          reject(
            new Error(`${ERROR_MESSAGES.CLIP_SPLIT_FAILED}: exit code ${code}, stderr: ${stderr}`)
          );
        });
      });

      await s3Client.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: CLIP_OUTPUT_KEY(jobId, highlight.highlightId),
          Body: createReadStream(outputPath),
        })
      );
    })
  );

  console.info(`[generateClips] 完了: jobId=${jobId}`);
};

type BuildHighlightsResult = {
  highlights: Highlight[];
  segments: TranscriptSegment[];
  /** AI 解析を行い、文字起こしも感情分析も失敗しなかったか。 */
  aiSucceeded: boolean;
};

/** 感情分析の方式を見比べるため、見どころを 1 行で出す。 */
const logHighlightsForComparison = (
  jobId: string,
  method: 'responses' | 'decisions',
  highlights: { startSec: number; endSec: number; source: string; dominantEmotion?: string }[]
): void => {
  const compact = highlights.map((h) => ({
    startSec: h.startSec,
    endSec: h.endSec,
    source: h.source,
    dominantEmotion: h.dominantEmotion,
  }));
  console.info(
    `[buildHighlights] 見どころの比較: jobId=${jobId} method=${method} highlights=${JSON.stringify(compact)}`
  );
};

const buildHighlights = async (
  jobId: string,
  localPath: string,
  tableName: string,
  awsRegion: string,
  openAiApiKey?: string,
  emotionFilter?: EmotionFilter,
  maxDurationSec?: number
): Promise<BuildHighlightsResult> => {
  const { size: videoFileSizeBytes } = await stat(localPath);
  console.info(`[buildHighlights] 開始: jobId=${jobId} videoFileSize=${videoFileSizeBytes}bytes`);

  const analyzer = new FfmpegVideoAnalyzer();
  const motionService = new MotionHighlightService(analyzer);
  const volumeService = new VolumeHighlightService(analyzer);
  const { durationSec: duration, measured } = await analyzer.measureDuration(localPath);
  // 申告された長さで判定した web 側をすり抜けた動画を、費用のかかる文字起こしより前に止める
  if (maxDurationSec !== undefined && duration > maxDurationSec) {
    throw new DurationLimitExceededError();
  }

  if (measured) {
    // 見どころの時刻の上限に使うため、申告値ではなく実際の長さで記録する
    await updateDurationSec(jobId, duration, tableName, awsRegion);
  }

  const initialProgress: AnalysisProgress = {
    motion: { status: 'in_progress' },
    volume: { status: 'in_progress' },
    ...(openAiApiKey ? { transcription: { status: 'in_progress' } } : {}),
  };
  await updateAnalysisProgress(jobId, initialProgress, tableName, awsRegion);

  const progress = { ...initialProgress };
  let aiFailed = false;

  console.info(`[buildHighlights] モーション・音量・文字起こし並列分析 開始: jobId=${jobId}`);
  const [motionScores, volumeScores, segments] = await Promise.all([
    motionService.analyzeMotion(localPath, duration).then(async (scores) => {
      progress.motion = { status: 'done' };
      await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
      console.info(
        `[buildHighlights] モーション分析 完了: jobId=${jobId} motionScores=${scores.length}`
      );
      return scores;
    }),
    volumeService.analyzeVolume(localPath, duration).then(async (scores) => {
      progress.volume = { status: 'done' };
      await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
      console.info(`[buildHighlights] 音量分析 完了: jobId=${jobId} volumeScores=${scores.length}`);
      return scores;
    }),
    openAiApiKey
      ? ((): Promise<TranscriptSegment[]> => {
          const transcriptionService = new TranscriptionService(createOpenAIClient(openAiApiKey));
          console.info(`[buildHighlights] 文字起こし開始: jobId=${jobId}`);
          return transcriptionService
            .transcribe(localPath, async (completed, total) => {
              progress.transcription = {
                status: completed === total ? 'done' : 'in_progress',
                ...(total > 1 ? { completed, total } : {}),
              };
              await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
            })
            .then(async (segs) => {
              progress.transcription = { status: 'done' };
              await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
              console.info(
                `[buildHighlights] 文字起こし完了: jobId=${jobId} segments=${segs.length}`
              );
              return segs;
            })
            .catch(async (err: unknown) => {
              console.warn('[buildHighlights] 文字起こしをスキップします:', err);
              aiFailed = true;
              progress.transcription = { status: 'failed' };
              await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
              return [] as TranscriptSegment[];
            });
        })()
      : Promise.resolve([] as TranscriptSegment[]),
  ]);
  console.info(
    `[buildHighlights] モーション・音量・文字起こし並列分析 完了: jobId=${jobId} motionScores=${motionScores.length} volumeScores=${volumeScores.length} segments=${segments.length}`
  );

  let emotionScores: EmotionHighlightScore[] = [];
  let shadowScores: EmotionHighlightScore[] = [];
  if (openAiApiKey && segments.length > 0) {
    progress.emotionScoring = { status: 'in_progress' };
    await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);

    const openAiClient = createOpenAIClient(openAiApiKey);
    // Decisions 方式は比べるための影で、見どころにも進捗にも使わない。
    // 失敗は握って警告のログだけを残し、実際に使う方式の結果を待たせない
    const shadowPromise: Promise<EmotionHighlightScore[]> = new DecisionsEmotionHighlightService(
      openAiClient
    )
      .getScores(segments, emotionFilter ?? 'any')
      .catch((error: unknown) => {
        console.warn(
          `[buildHighlights] Decisions 方式の感情分析に失敗しました: jobId=${jobId}`,
          error
        );
        return [] as EmotionHighlightScore[];
      });

    try {
      const emotionService = new EmotionHighlightService(openAiClient);
      console.info(`[buildHighlights] 感情分析開始: jobId=${jobId}`);
      emotionScores = await emotionService.getScores(
        segments,
        emotionFilter ?? 'any',
        async (completed, total) => {
          progress.emotionScoring = {
            status: completed === total ? 'done' : 'in_progress',
            ...(total > 1 ? { completed, total } : {}),
          };
          await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
        }
      );
      progress.emotionScoring = { status: 'done' };
      await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
      console.info(
        `[buildHighlights] 感情分析完了: jobId=${jobId} emotionScores=${emotionScores.length}`
      );
    } catch (error) {
      console.warn('[buildHighlights] 感情分析をスキップします:', error);
      aiFailed = true;
      progress.emotionScoring = { status: 'failed' };
      await updateAnalysisProgress(jobId, { ...progress }, tableName, awsRegion);
      await errorReporter.report('QuickClip 感情分析に失敗しスキップしました', error, {
        severity: 'warning',
        context: { jobId, stage: 'emotionScoring' },
      });
    }

    shadowScores = await shadowPromise;
  }

  const aggregationService = new HighlightAggregationService();
  const extracted =
    emotionScores.length > 0
      ? aggregationService.aggregate(motionScores, volumeScores, duration, emotionScores)
      : aggregationService.aggregate(motionScores, volumeScores, duration);
  if (openAiApiKey && segments.length > 0) {
    const shadowExtracted =
      shadowScores.length > 0
        ? aggregationService.aggregate(motionScores, volumeScores, duration, shadowScores)
        : aggregationService.aggregate(motionScores, volumeScores, duration);
    logHighlightsForComparison(jobId, 'responses', extracted);
    logHighlightsForComparison(jobId, 'decisions', shadowExtracted);
  }
  const sortedByStartSec = extracted.slice().sort((a, b) => a.startSec - b.startSec);
  const highlights = sortedByStartSec.map((item, index) => ({
    highlightId: randomUUID(),
    jobId,
    order: index + 1,
    startSec: item.startSec,
    endSec: item.endSec,
    source: item.source,
    dominantEmotion: item.dominantEmotion,
    expiresAt: 0, // persistHighlights で上書きされる
    status: 'unconfirmed' as const,
    clipStatus: 'PENDING' as const,
  }));
  return { highlights, segments, aiSucceeded: Boolean(openAiApiKey) && !aiFailed };
};

const updateBatchStage = async (
  jobId: string,
  batchStage: BatchStage,
  tableName: string,
  awsRegion: string
): Promise<void> => {
  const docClient = getDynamoDBDocumentClient(awsRegion);
  const jobRepo = createJobRepository(docClient, tableName);
  const service = new JobService(jobRepo);
  await service.updateBatchStage(jobId, batchStage);
};

const updateAnalysisProgress = async (
  jobId: string,
  progress: AnalysisProgress,
  tableName: string,
  awsRegion: string
): Promise<void> => {
  const docClient = getDynamoDBDocumentClient(awsRegion);
  const jobRepo = createJobRepository(docClient, tableName);
  const service = new JobService(jobRepo);
  await service.updateAnalysisProgress(jobId, progress);
};

const updateDurationSec = async (
  jobId: string,
  durationSec: number,
  tableName: string,
  awsRegion: string
): Promise<void> => {
  const docClient = getDynamoDBDocumentClient(awsRegion);
  const jobRepo = createJobRepository(docClient, tableName);
  const service = new JobService(jobRepo);
  await service.updateDurationSec(jobId, durationSec);
};

const updateErrorMessage = async (
  jobId: string,
  errorMessage: string,
  tableName: string,
  awsRegion: string
): Promise<void> => {
  const docClient = getDynamoDBDocumentClient(awsRegion);
  const jobRepo = createJobRepository(docClient, tableName);
  const service = new JobService(jobRepo);
  await service.updateErrorMessage(jobId, errorMessage);
};

const getJobOrThrow = async (jobId: string, tableName: string, awsRegion: string): Promise<Job> => {
  const docClient = getDynamoDBDocumentClient(awsRegion);
  const jobRepo = createJobRepository(docClient, tableName);
  const service = new JobService(jobRepo);
  const job = await service.getJob(jobId);
  if (!job) {
    throw new Error(ERROR_MESSAGES.JOB_NOT_FOUND(jobId));
  }
  return job;
};

/**
 * ジョブで数えた利用回数を、戻す・AI 解析なしへ付け替えるのいずれかで整える。
 *
 * 失敗しても元の処理の扱いを妨げないよう、例外は報告にとどめる。
 * 戻しは Batch のコンテナごと落ちた場合などには到達しないため、その場合は戻らない。
 * 利用者の不利益よりも、戻す仕組みを複雑にしない側に倒している。
 */
const settleJobUsage = async (
  env: QuickClipBatchRunInput,
  operation: 'releaseForJob' | 'switchToNoAiForJob'
): Promise<void> => {
  try {
    const docClient = getDynamoDBDocumentClient(env.awsRegion);
    const jobRepo = createJobRepository(docClient, env.tableName);
    const job = await new JobService(jobRepo).getJob(env.jobId);
    if (!job) {
      return;
    }
    const usageService = new UsageService(createUsageRepository(docClient, env.tableName));
    await usageService[operation](job, jobRepo);
  } catch (error) {
    await errorReporter.report('QuickClip 利用回数を整えられませんでした', error, {
      severity: 'warning',
      context: { jobId: env.jobId, operation },
    });
  }
};

const runExtract = async (env: QuickClipBatchRunInput): Promise<void> => {
  const localVideoPath = VIDEO_INPUT_PATH(env.jobId);

  console.info(`[runExtract] downloading ステージ開始: jobId=${env.jobId}`);
  await updateBatchStage(env.jobId, 'downloading', env.tableName, env.awsRegion);
  await downloadSourceVideo(env.bucketName, env.jobId, localVideoPath, env.awsRegion);

  console.info(`[runExtract] analyzing ステージ開始: jobId=${env.jobId}`);
  await updateBatchStage(env.jobId, 'analyzing', env.tableName, env.awsRegion);
  const job = await getJobOrThrow(env.jobId, env.tableName, env.awsRegion);
  const { highlights, segments, aiSucceeded } = await buildHighlights(
    env.jobId,
    localVideoPath,
    env.tableName,
    env.awsRegion,
    // AI 解析なしのジョブは API キーがあっても文字起こし・感情分析をしない。
    // 環境変数だけでなくジョブの記録も見るのは、AI_ANALYSIS を渡さない版の web が投入したジョブでも崩れないようにするため
    env.aiAnalysis === false || job.aiAnalysis === false ? undefined : env.openAiApiKey,
    env.emotionFilter,
    job.maxDurationSec
  );

  console.info(`[runExtract] clipping ステージ開始: jobId=${env.jobId}`);
  await updateBatchStage(env.jobId, 'clipping', env.tableName, env.awsRegion);
  await generateClips(env.jobId, localVideoPath, highlights, env.bucketName, env.awsRegion);

  console.info(`[runExtract] aggregating ステージ開始: jobId=${env.jobId}`);
  await updateBatchStage(env.jobId, 'aggregating', env.tableName, env.awsRegion);
  const { expiresAt } = job;
  await persistHighlights(env.jobId, highlights, expiresAt, env.tableName, env.awsRegion);
  console.info(`[runExtract] ハイライト保存完了: jobId=${env.jobId} count=${highlights.length}`);

  if (segments.length > 0) {
    try {
      const s3Client = getS3Client(env.awsRegion);
      await s3Client.send(
        new PutObjectCommand({
          Bucket: env.bucketName,
          Key: TRANSCRIPT_OUTPUT_KEY(env.jobId),
          Body: JSON.stringify(segments),
          ContentType: 'application/json',
        })
      );
      console.info(
        `[runExtract] 文字起こし保存完了: jobId=${env.jobId} segments=${segments.length}`
      );
    } catch (error) {
      console.warn('[runExtract] 文字起こしの保存に失敗しました（処理は継続します）:', error);
    }
  } else {
    console.info(
      `[runExtract] 文字起こしセグメントが0件のため transcript.json を保存しません: jobId=${env.jobId}`
    );
  }

  if (!aiSucceeded) {
    // AI 解析ありで数えたのに成果が無いジョブは、AI 解析なしの 1 回に付け替える
    await settleJobUsage(env, 'switchToNoAiForJob');
  }
};

export const runQuickClipBatch = async (env: QuickClipBatchRunInput): Promise<void> => {
  try {
    await runExtract(env);
  } catch (error) {
    const message = toErrorMessage(error);
    // 理由を問わず戻す。エラーメッセージの記録が失敗しても戻せるよう先に行う
    await settleJobUsage(env, 'releaseForJob');
    await updateErrorMessage(env.jobId, message, env.tableName, env.awsRegion);
    if (error instanceof DurationLimitExceededError) {
      // 利用者側の上限による失敗は障害ではないため報告しない。
      // Batch ジョブは成功で終えるので、失敗として見せるのは web が記録したエラーメッセージで行う
      return;
    }
    await errorReporter.report('QuickClip 抽出処理が失敗しました', error, {
      context: { jobId: env.jobId, command: env.command },
    });
    throw error;
  }
};
