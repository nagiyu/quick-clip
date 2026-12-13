import type {
  EmotionFilter,
  EmotionHighlightScore,
  EmotionLabel,
} from './highlight-extractor.service.js';

/** 感情分析で 1 回の API 呼び出しに渡す行数。 */
export const SEGMENTS_PER_CHUNK = 50;
export const MAX_RETRIES = 3;
export const REQUEST_TIMEOUT_MS = 600_000;
export const EMOTION_SCORING_CONCURRENCY = 3;
export const LLM_USAGE_SERVICE = 'quick-clip';
export const LLM_USAGE_PURPOSE = 'emotion-scoring';

export const TIMEOUT_ERROR_MESSAGE = 'OpenAI APIの呼び出しがタイムアウトしました';

/** 感情ごとの 4 値 (0.0〜1.0)。 */
export type EmotionValues = Record<EmotionLabel, number>;

/** 感情ラベルと、モデルに伝える説明。方式によらず同じ基準で評価させるため共有する。 */
export const EMOTION_DESCRIPTIONS: ReadonlyArray<readonly [EmotionLabel, string]> = [
  ['laugh', '笑い・面白さ（「草」「ｗｗｗ」「笑」「ウケる」「面白い」なども含む）'],
  ['excite', '興奮・盛り上がり（「やばい」「すごい」「マジ」「えぐい」なども含む）'],
  ['touch', '感動・エモさ'],
  ['tension', '緊張・ドキドキ'],
];

export function chunkArray<T>(array: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

export function toScore(item: EmotionValues, filter: EmotionFilter): number {
  if (filter === 'any') {
    return Math.max(item.laugh, item.excite, item.touch, item.tension);
  }
  return item[filter];
}

export function toDominantEmotion(item: EmotionValues): EmotionLabel {
  const entries: [EmotionLabel, number][] = [
    ['laugh', item.laugh],
    ['excite', item.excite],
    ['touch', item.touch],
    ['tension', item.tension],
  ];
  return entries.reduce((best, current) => (current[1] > best[1] ? current : best))[0];
}

/**
 * 方式を比べるための 1 行のログを出す。保存はしない。
 *
 * 同点の割合は 1 - (異なる強さの数 / 件数)。強さが同じ値に偏るほど 1 に近づき、
 * 見どころの順位付けに使える差が減っていることを表す。
 */
export function logScoringSummary(params: {
  logPrefix: string;
  method: string;
  startedAt: number;
  segmentCount: number;
  results: EmotionHighlightScore[];
  missingSegmentCount: number;
}): void {
  const { results } = params;
  const distinct = new Set(results.map((r) => r.score)).size;
  const tieRatio = results.length === 0 ? 0 : 1 - distinct / results.length;
  console.info(
    `${params.logPrefix} 比較ログ: method=${params.method} durationMs=${Date.now() - params.startedAt} segments=${params.segmentCount} results=${results.length} missingSegments=${params.missingSegmentCount} tieRatio=${tieRatio.toFixed(3)}`
  );
}
