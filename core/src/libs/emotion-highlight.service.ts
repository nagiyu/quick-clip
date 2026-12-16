import {
  runWithConcurrency,
  withRetry,
  withTimeout,
  extractOpenAIResponsesUsage,
  logLLMUsage,
} from '@nagiyu/common';
import type OpenAI from 'openai';
import type { Decision, DecisionCreateParams } from 'openai/resources/decisions';
import type {
  EmotionFilter,
  EmotionHighlightScore,
  EmotionLabel,
} from './highlight-extractor.service.js';
import type { TranscriptSegment } from './transcription.service.js';

/** 感情分析で 1 回の API 呼び出しに渡す行数。 */
const SEGMENTS_PER_CHUNK = 50;
const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 600_000;
const EMOTION_SCORING_CONCURRENCY = 3;
const LLM_USAGE_SERVICE = 'quick-clip';
const LLM_USAGE_PURPOSE = 'emotion-scoring';

/** 感情ごとの 4 値 (0.0〜1.0)。 */
type EmotionValues = Record<EmotionLabel, number>;

/** 感情ラベルと、モデルに伝える説明。 */
const EMOTION_DESCRIPTIONS: ReadonlyArray<readonly [EmotionLabel, string]> = [
  ['laugh', '笑い・面白さ（「草」「ｗｗｗ」「笑」「ウケる」「面白い」なども含む）'],
  ['excite', '興奮・盛り上がり（「やばい」「すごい」「マジ」「えぐい」なども含む）'],
  ['touch', '感動・エモさ'],
  ['tension', '緊張・ドキドキ'],
];

function chunkArray<T>(array: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

function toScore(item: EmotionValues, filter: EmotionFilter): number {
  if (filter === 'any') {
    return Math.max(item.laugh, item.excite, item.touch, item.tension);
  }
  return item[filter];
}

function toDominantEmotion(item: EmotionValues): EmotionLabel {
  const entries: [EmotionLabel, number][] = [
    ['laugh', item.laugh],
    ['excite', item.excite],
    ['touch', item.touch],
    ['tension', item.tension],
  ];
  return entries.reduce((best, current) => (current[1] > best[1] ? current : best))[0];
}

const LOG_PREFIX = '[EmotionHighlightService]';
const OPENAI_MODEL = 'gpt-6-luna';

const ERROR_MESSAGES = {
  TIMEOUT: 'OpenAI APIの呼び出しがタイムアウトしました',
} as const;

/** 問いの name の区切り。`<チャンク内の行番号>:<感情>` の形にする。 */
const QUESTION_NAME_SEPARATOR = ':';

type Question = DecisionCreateParams.QuestionParamPredicate;

function toQuestionName(index: number, emotion: EmotionLabel): string {
  return `${index}${QUESTION_NAME_SEPARATOR}${emotion}`;
}

/** 答えの name を行番号と感情に戻す。この形でなければ null。 */
function parseQuestionName(name: string | null): { index: number; emotion: EmotionLabel } | null {
  if (name === null) {
    return null;
  }
  const separatorAt = name.indexOf(QUESTION_NAME_SEPARATOR);
  if (separatorAt < 0) {
    return null;
  }
  const rawIndex = name.slice(0, separatorAt);
  const emotion = EMOTION_DESCRIPTIONS.find(([label]) => label === name.slice(separatorAt + 1));
  if (!/^\d+$/.test(rawIndex) || !emotion) {
    return null;
  }
  return { index: Number(rawIndex), emotion: emotion[0] };
}

function createInput(segments: TranscriptSegment[]): string {
  const segmentText = segments.map((s, index) => `[${index}] ${s.text.trim()}`).join('\n');

  return [
    'あなたは動画コンテンツの感情分析の専門家です。以下はゲーム実況の文字起こしです。',
    '各行の先頭の [番号] は行の番号です。',
    '',
    '感情カテゴリ:',
    ...EMOTION_DESCRIPTIONS.map(([emotion, description]) => `- ${emotion}: ${description}`),
    '',
    '文字起こし:',
    segmentText,
  ].join('\n');
}

function createQuestions(segments: TranscriptSegment[]): Question[] {
  return segments.flatMap((_, index) =>
    EMOTION_DESCRIPTIONS.map(([emotion, description]) => ({
      type: 'predicate' as const,
      name: toQuestionName(index, emotion),
      instructions: `行 [${index}] に、${description} が表れているか`,
    }))
  );
}

type ChunkAnswers = {
  /** チャンク内の行番号ごとの感情の確率。答えが 1 つもない行は含めない。 */
  values: Map<number, EmotionValues>;
  refusalCount: number;
  /** 答えが返らなかった問いの数 (refusal は含めない)。 */
  missingCount: number;
};

function collectAnswers(decision: Decision, segmentCount: number): ChunkAnswers {
  const values = new Map<number, EmotionValues>();
  let refusalCount = 0;
  let answeredCount = 0;

  for (const answer of decision.answers ?? []) {
    if (answer.type === 'refusal') {
      refusalCount++;
      continue;
    }
    const key = parseQuestionName(answer.name);
    if (answer.type !== 'predicate' || key === null || key.index >= segmentCount) {
      continue;
    }
    // 返らなかった感情は 0 として扱う
    const row = values.get(key.index) ?? { laugh: 0, excite: 0, touch: 0, tension: 0 };
    row[key.emotion] = answer.probability;
    values.set(key.index, row);
    answeredCount++;
  }

  const questionCount = segmentCount * EMOTION_DESCRIPTIONS.length;
  return {
    values,
    refusalCount,
    missingCount: Math.max(0, questionCount - answeredCount - refusalCount),
  };
}

/**
 * Decisions API で感情を採点する。行ごと・感情ごとの問いに対する確率を強さにする。
 *
 * 秒数はモデルに書かせず、入力の行から引く。
 */
export class EmotionHighlightService {
  private readonly client: OpenAI;

  constructor(client: OpenAI) {
    this.client = client;
  }

  public async getScores(
    segments: TranscriptSegment[],
    filter: EmotionFilter,
    onProgress?: (completed: number, total: number) => Promise<void>
  ): Promise<EmotionHighlightScore[]> {
    const chunks = chunkArray(segments, SEGMENTS_PER_CHUNK);
    console.info(
      `${LOG_PREFIX} getScores 開始: segments=${segments.length} chunks=${chunks.length}`
    );

    // 並列実行ではチャンク番号の完了順が入れ替わるため、完了件数で進捗を報告する
    let completedChunks = 0;
    const chunkResults = await runWithConcurrency(
      chunks.map((chunk, chunkIndex) => async () => {
        const label = `チャンク${chunkIndex + 1}/${chunks.length}`;
        console.info(`${LOG_PREFIX} ${label} API 呼び出し開始`);
        const decision = await withRetry(
          async () =>
            withTimeout(
              this.client.decisions.create({
                model: OPENAI_MODEL,
                input: createInput(chunk),
                questions: createQuestions(chunk),
              }),
              REQUEST_TIMEOUT_MS,
              ERROR_MESSAGES.TIMEOUT
            ),
          {
            maxRetries: MAX_RETRIES,
            shouldRetry: (error) =>
              !(error instanceof Error && error.message === ERROR_MESSAGES.TIMEOUT),
            logger: {
              warn: (message: string, meta?: Record<string, unknown>) => {
                console.warn(`${LOG_PREFIX} ${label} リトライ: ${message}`, meta);
              },
              error: (message: string, meta?: Record<string, unknown>) => {
                console.error(`${LOG_PREFIX} ${label} リトライ上限: ${message}`, meta);
              },
            },
          }
        );
        console.info(`${LOG_PREFIX} ${label} API 呼び出し完了`);
        // Decisions の usage は Responses の usage と同じ形
        logLLMUsage({
          service: LLM_USAGE_SERVICE,
          purpose: LLM_USAGE_PURPOSE,
          model: OPENAI_MODEL,
          outcome: 'completed',
          ...extractOpenAIResponsesUsage(decision.usage),
        });

        const answers = collectAnswers(decision, chunk.length);
        if (answers.refusalCount > 0 || answers.missingCount > 0) {
          console.warn(
            `${LOG_PREFIX} ${label} 答えのない問いを 0 として扱います: refusal=${answers.refusalCount} 欠け=${answers.missingCount}`
          );
        }

        completedChunks++;
        if (onProgress && chunks.length > 1) {
          await onProgress(completedChunks, chunks.length);
        }
        return answers;
      }),
      EMOTION_SCORING_CONCURRENCY
    );

    const results: EmotionHighlightScore[] = [];
    chunkResults.forEach((answers, chunkIndex) => {
      const chunk = chunks[chunkIndex];
      // 行の順に並べる。4 感情とも答えのない行は結果に含めない
      [...answers.values.entries()]
        .sort(([a], [b]) => a - b)
        .forEach(([index, item]) => {
          results.push({
            second: chunk[index].start,
            score: toScore(item, filter),
            dominantEmotion: toDominantEmotion(item),
          });
        });
    });

    return results;
  }
}
