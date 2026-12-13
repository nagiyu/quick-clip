import { zodTextFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import {
  runWithConcurrency,
  withRetry,
  withTimeout,
  extractOpenAIResponsesUsage,
  logLLMUsage,
  resolveOpenAIResponsesOutcome,
} from '@nagiyu/common';
import type OpenAI from 'openai';
import type { ReasoningEffort } from 'openai/resources/shared';
import type { EmotionFilter, EmotionHighlightScore } from './highlight-extractor.service.js';
import type { TranscriptSegment } from './transcription.service.js';
import {
  EMOTION_DESCRIPTIONS,
  EMOTION_SCORING_CONCURRENCY,
  LLM_USAGE_PURPOSE,
  LLM_USAGE_SERVICE,
  MAX_RETRIES,
  REQUEST_TIMEOUT_MS,
  SEGMENTS_PER_CHUNK,
  TIMEOUT_ERROR_MESSAGE,
  chunkArray,
  logScoringSummary,
  toDominantEmotion,
  toScore,
} from './emotion-scoring-shared.js';

const OPENAI_MODEL = 'gpt-5.6-luna';
/**
 * emotion-scoring 用の reasoning.effort。
 *
 * セグメントごとの構造化スコアリングであり、出力はスキーマで縛られた 0.0〜1.0 の数値。
 * dev 実測では reasoning/出力比 14.9% と全用途中で最も低い部類で、モデル自身もあまり
 * reasoning を使っていない。これを踏まえ `none` に倒し reasoning コストを削る。
 *
 * 呼び出し回数は `SEGMENTS_PER_CHUNK` によるチャンク分割で決まるため、**動画の長さに比例
 * する**。実測に使った変換は 56 呼び出し（reasoning 合計 15,830 トークン）だったが、短い
 * 動画では 1 呼び出しで終わる。したがって before の実測値（56 件）は単一の変換から得た
 * ものであり、1 変換あたりの削減量は動画長によって大きく変わる。
 *
 * 設定後の dev 実測では reasoning が 0 トークンになることを確認済み。
 *
 * @see Issue #3780 "reasoning.effort の用途別チューニング"（Step 2: 実測にもとづく effort 設定）
 */
const OPENAI_REASONING_EFFORT = 'none' satisfies ReasoningEffort;

const ERROR_MESSAGES = {
  TIMEOUT: TIMEOUT_ERROR_MESSAGE,
} as const;

const emotionScoresSchema = z.object({
  items: z.array(
    z.object({
      second: z.number(),
      laugh: z.number(),
      excite: z.number(),
      touch: z.number(),
      tension: z.number(),
    })
  ),
});

function createPrompt(segments: TranscriptSegment[]): string {
  const segmentText = segments.map((s) => `[${s.start.toFixed(1)}] ${s.text.trim()}`).join('\n');

  return [
    'あなたは動画コンテンツの感情分析の専門家です。以下はゲーム実況の文字起こしです。',
    '各セグメントについて、以下の感情カテゴリを 0.0〜1.0 で評価してください:',
    ...EMOTION_DESCRIPTIONS.map(([emotion, description]) => `- ${emotion}: ${description}`),
    '',
    '文字起こし:',
    segmentText,
  ].join('\n');
}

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
    const startedAt = Date.now();
    const chunks = chunkArray(segments, SEGMENTS_PER_CHUNK);
    console.info(
      `[EmotionHighlightService] getScores 開始: segments=${segments.length} chunks=${chunks.length}`
    );
    const allItems: Array<{
      second: number;
      laugh: number;
      excite: number;
      touch: number;
      tension: number;
    }> = [];

    // 並列実行ではチャンク番号の完了順が入れ替わるため、完了件数で進捗を報告する
    let completedChunks = 0;
    const responses = await runWithConcurrency(
      chunks.map((chunk, chunkIndex) => async () => {
        console.info(
          `[EmotionHighlightService] チャンク${chunkIndex + 1}/${chunks.length} API 呼び出し開始`
        );
        const response = await withRetry(
          async () =>
            withTimeout(
              this.client.responses.parse({
                model: OPENAI_MODEL,
                stream: false,
                reasoning: { effort: OPENAI_REASONING_EFFORT },
                text: {
                  format: zodTextFormat(emotionScoresSchema, 'emotion_scores'),
                },
                input: [
                  {
                    role: 'user',
                    content: [
                      {
                        type: 'input_text',
                        text: createPrompt(chunk),
                      },
                    ],
                  },
                ],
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
                console.warn(
                  `[EmotionHighlightService] チャンク${chunkIndex + 1}/${chunks.length} リトライ: ${message}`,
                  meta
                );
              },
              error: (message: string, meta?: Record<string, unknown>) => {
                console.error(
                  `[EmotionHighlightService] チャンク${chunkIndex + 1}/${chunks.length} リトライ上限: ${message}`,
                  meta
                );
              },
            },
          }
        );
        console.info(
          `[EmotionHighlightService] チャンク${chunkIndex + 1}/${chunks.length} API 呼び出し完了`
        );
        logLLMUsage({
          service: LLM_USAGE_SERVICE,
          purpose: LLM_USAGE_PURPOSE,
          model: OPENAI_MODEL,
          reasoningEffort: OPENAI_REASONING_EFFORT,
          outcome: resolveOpenAIResponsesOutcome(response.status),
          ...extractOpenAIResponsesUsage(response.usage),
        });
        completedChunks++;
        if (onProgress && chunks.length > 1) {
          await onProgress(completedChunks, chunks.length);
        }
        return response;
      }),
      EMOTION_SCORING_CONCURRENCY
    );
    for (const response of responses) {
      allItems.push(...(response.output_parsed?.items ?? []));
    }

    const results = allItems.map((item) => ({
      second: item.second,
      score: toScore(item, filter),
      dominantEmotion: toDominantEmotion(item),
    }));

    // second はモデルが書き写すため、入力の行の start に当たらないものは取りこぼしとして数える
    const returnedSeconds = new Set(allItems.map((item) => item.second.toFixed(1)));
    logScoringSummary({
      logPrefix: '[EmotionHighlightService]',
      method: 'responses',
      startedAt,
      segmentCount: segments.length,
      results,
      missingSegmentCount: segments.filter((s) => !returnedSeconds.has(s.start.toFixed(1))).length,
    });
    return results;
  }
}
