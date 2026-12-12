import { logger } from '@nagiyu/common';
import { DecisionsEmotionHighlightService } from '../../../src/libs/decisions-emotion-highlight.service.js';
import type { TranscriptSegment } from '../../../src/libs/transcription.service.js';

const mockCreate = jest.fn();

const mockClient = {
  decisions: {
    create: mockCreate,
  },
} as never;

const testSegments: TranscriptSegment[] = [
  { start: 0.0, end: 5.0, text: 'やばい！これは面白すぎるwww' },
  { start: 5.3, end: 10.0, text: 'マジで？どういうことだよ' },
];

const makeSegments = (count: number): TranscriptSegment[] =>
  Array.from({ length: count }, (_, i) => ({
    start: i * 5.0,
    end: i * 5.0 + 4.9,
    text: `セグメント${i + 1}`,
  }));

const predicate = (name: string | null, probability: number) => ({
  type: 'predicate' as const,
  name,
  probability,
});

/** 行ごとの 4 感情の確率から、Decisions の答えを作る。 */
const answersFor = (
  rows: Array<{ index: number; laugh: number; excite: number; touch: number; tension: number }>
) =>
  rows.flatMap((row) =>
    (['laugh', 'excite', 'touch', 'tension'] as const).map((emotion) =>
      predicate(`${row.index}:${emotion}`, row[emotion])
    )
  );

const defaultRows = [
  { index: 0, laugh: 0.9, excite: 0.5, touch: 0.1, tension: 0.2 },
  { index: 1, laugh: 0.2, excite: 0.8, touch: 0.3, tension: 0.7 },
];

describe('DecisionsEmotionHighlightService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.spyOn(console, 'info').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const run = async (
    segments: TranscriptSegment[],
    filter: Parameters<DecisionsEmotionHighlightService['getScores']>[1],
    onProgress?: (completed: number, total: number) => Promise<void>
  ) => {
    const service = new DecisionsEmotionHighlightService(mockClient);
    const promise = service.getScores(segments, filter, onProgress);
    await jest.runAllTimersAsync();
    return promise;
  };

  it('filter=any のとき各行の 4 感情の最大値と dominantEmotion を返し、second は入力の start を使う', async () => {
    mockCreate.mockResolvedValue({ answers: answersFor(defaultRows) });

    const result = await run(testSegments, 'any');

    expect(result).toEqual([
      { second: 0.0, score: 0.9, dominantEmotion: 'laugh' },
      { second: 5.3, score: 0.8, dominantEmotion: 'excite' },
    ]);
  });

  it.each([
    ['laugh', [0.9, 0.2]],
    ['excite', [0.5, 0.8]],
    ['touch', [0.1, 0.3]],
    ['tension', [0.2, 0.7]],
  ] as const)('filter=%s のとき該当の感情の確率を強さにする', async (filter, expected) => {
    mockCreate.mockResolvedValue({ answers: answersFor(defaultRows) });

    const result = await run(testSegments, filter);

    expect(result.map((r) => r.score)).toEqual(expected);
  });

  it('答えの順序に関わらず、name で行と感情に結び付ける', async () => {
    mockCreate.mockResolvedValue({ answers: answersFor(defaultRows).reverse() });

    const result = await run(testSegments, 'any');

    expect(result).toEqual([
      { second: 0.0, score: 0.9, dominantEmotion: 'laugh' },
      { second: 5.3, score: 0.8, dominantEmotion: 'excite' },
    ]);
  });

  it('refusal の答えはその感情を 0 として扱い、件数をログに出す', async () => {
    const answers = answersFor(defaultRows).filter((a) => a.name !== '0:laugh');
    answers.push({ type: 'refusal', name: '0:laugh' } as never);
    mockCreate.mockResolvedValue({ answers });
    const warnSpy = jest.spyOn(console, 'warn');

    const result = await run(testSegments, 'any');

    expect(result[0]).toEqual({ second: 0.0, score: 0.5, dominantEmotion: 'excite' });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('refusal=1 欠け=0'));
  });

  it('返ってこなかった問いはその感情を 0 として扱い、4 感情とも答えのない行は結果に含めない', async () => {
    const answers = answersFor(defaultRows).filter((a) => a.name !== '0:laugh');
    // 行 1 は 4 感情とも答えがない
    mockCreate.mockResolvedValue({
      answers: answers.filter((a) => !a.name?.startsWith('1:')),
    });
    const warnSpy = jest.spyOn(console, 'warn');

    const result = await run(testSegments, 'laugh');

    expect(result).toEqual([{ second: 0.0, score: 0, dominantEmotion: 'excite' }]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('refusal=0 欠け=5'));
  });

  it('name が読めない答え・範囲外の行・predicate 以外の答えは無視する', async () => {
    mockCreate.mockResolvedValue({
      answers: [
        ...answersFor([defaultRows[0]!]),
        predicate(null, 1),
        predicate('abc', 1),
        predicate('x:laugh', 1),
        predicate('0:unknown', 1),
        predicate('9:laugh', 1),
        { type: 'score', name: '1:laugh', score: 1, confidence: 1, probabilities: [] },
      ],
    });

    const result = await run(testSegments, 'any');

    expect(result).toEqual([{ second: 0.0, score: 0.9, dominantEmotion: 'laugh' }]);
  });

  it('answers が無いレスポンスでも空配列を返す', async () => {
    mockCreate.mockResolvedValue({});

    expect(await run(testSegments, 'any')).toEqual([]);
  });

  it('行の番号つきの入力と、行ごと・感情ごとの predicate の問いで呼び出す', async () => {
    mockCreate.mockResolvedValue({ answers: [] });

    await run(testSegments, 'any');

    const body = mockCreate.mock.calls[0]![0];
    expect(body.model).toBe('gpt-6-luna');
    expect(body.input).toContain('ゲーム実況');
    expect(body.input).toContain('[0] やばい！これは面白すぎるwww');
    expect(body.input).toContain('[1] マジで？どういうことだよ');
    expect(body.input).toContain('- touch: 感動・エモさ');
    expect(body.questions).toHaveLength(8);
    expect(body.questions[0]).toEqual({
      type: 'predicate',
      name: '0:laugh',
      instructions: expect.stringContaining('行 [0] に、笑い・面白さ'),
    });
    expect(body.questions[7].name).toBe('1:tension');
  });

  it('1 チャンクは 50 行 (200 問) で、51 行なら 2 回に分けてチャンク内の番号で問う', async () => {
    mockCreate.mockResolvedValue({ answers: [] });

    await run(makeSegments(51), 'any');

    expect(mockCreate).toHaveBeenCalledTimes(2);
    const questionCounts = mockCreate.mock.calls.map((call) => call[0].questions.length);
    expect(questionCounts).toEqual([200, 4]);
  });

  it('チャンクをまたいでも second は元の行の start を使い、結果は順序通り結合される', async () => {
    const segments = makeSegments(51);
    mockCreate
      .mockResolvedValueOnce({
        answers: answersFor([{ index: 49, laugh: 0.1, excite: 0.2, touch: 0.3, tension: 0.4 }]),
      })
      .mockResolvedValueOnce({
        answers: answersFor([{ index: 0, laugh: 0.4, excite: 0.3, touch: 0.2, tension: 0.1 }]),
      });

    const result = await run(segments, 'any');

    expect(result.map((r) => r.second)).toEqual([49 * 5.0, 50 * 5.0]);
  });

  it('API エラー時は 3 回リトライしてエラーをスローする', async () => {
    mockCreate.mockRejectedValue(new Error('API error'));

    const service = new DecisionsEmotionHighlightService(mockClient);
    const promise = service.getScores(testSegments, 'any');
    const [, error] = await Promise.all([jest.runAllTimersAsync(), promise.catch((e) => e)]);

    expect(error).toBeInstanceOf(Error);
    expect(mockCreate).toHaveBeenCalledTimes(4);
  });

  it('1 回目の失敗後、2 回目で成功する', async () => {
    mockCreate
      .mockRejectedValueOnce(new Error('一時的なエラー'))
      .mockResolvedValue({ answers: answersFor(defaultRows) });

    const result = await run(testSegments, 'any');

    expect(result).toHaveLength(2);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('タイムアウト時はリトライせずにエラーをスローする', async () => {
    mockCreate.mockImplementation(() => new Promise(() => undefined));

    const service = new DecisionsEmotionHighlightService(mockClient);
    const promise = service.getScores(testSegments, 'any');
    const [, error] = await Promise.all([jest.runAllTimersAsync(), promise.catch((e) => e)]);

    expect((error as Error).message).toContain('タイムアウト');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('onProgress はチャンク数 > 1 のとき完了件数で呼ばれ、1 チャンクのときは呼ばれない', async () => {
    mockCreate.mockResolvedValue({ answers: [] });
    const onProgress = jest.fn().mockResolvedValue(undefined);

    await run(makeSegments(100), 'any', onProgress);
    expect(onProgress.mock.calls).toEqual([
      [1, 2],
      [2, 2],
    ]);

    onProgress.mockClear();
    await run(makeSegments(50), 'any', onProgress);
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('service=quick-clip / purpose=emotion-scoring で usage ログをチャンクごとに出力する', async () => {
    const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => undefined);
    const usage = {
      input_tokens: 300,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 120,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 420,
    };
    mockCreate.mockResolvedValue({ answers: [], usage });

    await run(testSegments, 'any');

    expect(infoSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        service: 'quick-clip',
        purpose: 'emotion-scoring',
        model: 'gpt-6-luna',
        outcome: 'completed',
        inputTokens: 300,
        outputTokens: 120,
        totalTokens: 420,
      })
    );
    expect((infoSpy.mock.calls[0]![1] as Record<string, unknown>).reasoningEffort).toBeUndefined();
  });

  it('比較ログに方式・件数・取りこぼした行・同点の割合を出す', async () => {
    mockCreate.mockResolvedValue({
      answers: answersFor([
        { index: 0, laugh: 0.5, excite: 0, touch: 0, tension: 0 },
        { index: 1, laugh: 0.5, excite: 0, touch: 0, tension: 0 },
        { index: 2, laugh: 0.9, excite: 0, touch: 0, tension: 0 },
      ]),
    });
    const infoSpy = jest.spyOn(console, 'info');

    await run(makeSegments(4), 'any');

    const summary = infoSpy.mock.calls.map((c) => String(c[0])).find((m) => m.includes('比較ログ'));
    expect(summary).toContain('method=decisions');
    expect(summary).toContain('segments=4 results=3 missingSegments=1');
    expect(summary).toContain('tieRatio=0.333');
  });

  it('結果が 0 件のときの同点の割合は 0 になる', async () => {
    mockCreate.mockResolvedValue({ answers: [] });
    const infoSpy = jest.spyOn(console, 'info');

    await run(testSegments, 'any');

    const summary = infoSpy.mock.calls.map((c) => String(c[0])).find((m) => m.includes('比較ログ'));
    expect(summary).toContain('tieRatio=0.000');
  });
});
