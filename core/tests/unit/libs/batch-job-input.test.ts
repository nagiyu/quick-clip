import {
  BATCH_JOB_ENV_NAMES,
  DEFAULT_EMOTION_FILTER,
  DEFAULT_EMOTION_SCORING_METHOD,
  EMOTION_FILTERS,
  EMOTION_SCORING_METHODS,
  readBatchJobInput,
  toBatchJobEnvironment,
} from '../../../src/libs/batch-job-input.js';

describe('toBatchJobEnvironment', () => {
  it('起動ごとの入力だけを name / value の配列に変換する', () => {
    const environment = toBatchJobEnvironment({
      command: 'extract',
      jobId: 'job-1',
      emotionFilter: 'laugh',
      emotionScoringMethod: 'decisions',
      aiAnalysis: true,
    });

    expect(environment).toEqual([
      { name: 'BATCH_COMMAND', value: 'extract' },
      { name: 'JOB_ID', value: 'job-1' },
      { name: 'EMOTION_FILTER', value: 'laugh' },
      { name: 'EMOTION_SCORING_METHOD', value: 'decisions' },
      { name: 'AI_ANALYSIS', value: 'true' },
    ]);
  });

  it('ジョブ定義が持つ値を含まない', () => {
    const names = toBatchJobEnvironment({
      command: 'extract',
      jobId: 'job-1',
      emotionFilter: 'any',
      emotionScoringMethod: 'responses',
      aiAnalysis: true,
    }).map((entry) => entry.name);

    expect(names).not.toContain('DYNAMODB_TABLE_NAME');
    expect(names).not.toContain('S3_BUCKET');
    expect(names).not.toContain('AWS_REGION');
  });

  it('変換結果を読み取り関数に渡すと元の入力に戻る', () => {
    const input = {
      command: 'extract',
      jobId: 'job_2-A',
      emotionFilter: 'tension',
      emotionScoringMethod: 'decisions',
      aiAnalysis: false,
    } as const;
    const record = Object.fromEntries(
      toBatchJobEnvironment(input).map((entry) => [entry.name, entry.value])
    );

    expect(readBatchJobInput(record)).toEqual(input);
  });
});

describe('readBatchJobInput', () => {
  const validEnv = {
    [BATCH_JOB_ENV_NAMES.COMMAND]: 'extract',
    [BATCH_JOB_ENV_NAMES.JOB_ID]: 'job-1',
  };

  it('必須の変数を読み取り、EMOTION_FILTER 未設定なら既定値になる', () => {
    expect(readBatchJobInput(validEnv)).toEqual({
      command: 'extract',
      jobId: 'job-1',
      emotionFilter: DEFAULT_EMOTION_FILTER,
      emotionScoringMethod: DEFAULT_EMOTION_SCORING_METHOD,
      aiAnalysis: true,
    });
  });

  it('AI_ANALYSIS 未設定なら AI 解析ありになる (この変数を渡さない版の web が投入したジョブ)', () => {
    expect(readBatchJobInput(validEnv).aiAnalysis).toBe(true);
    expect(readBatchJobInput({ ...validEnv, AI_ANALYSIS: '  ' }).aiAnalysis).toBe(true);
  });

  it('AI_ANALYSIS = false なら AI 解析なしになる', () => {
    expect(readBatchJobInput({ ...validEnv, AI_ANALYSIS: 'false' }).aiAnalysis).toBe(false);
    expect(readBatchJobInput({ ...validEnv, AI_ANALYSIS: 'true' }).aiAnalysis).toBe(true);
  });

  it('不正な AI_ANALYSIS でエラーになる', () => {
    expect(() => readBatchJobInput({ ...validEnv, AI_ANALYSIS: 'no' })).toThrow(
      'AI_ANALYSIS の値が不正です'
    );
  });

  it('前後の空白を取り除いて読み取る', () => {
    expect(
      readBatchJobInput({
        BATCH_COMMAND: ' extract ',
        JOB_ID: ' job-1 ',
        EMOTION_FILTER: ' laugh ',
      })
    ).toEqual({
      command: 'extract',
      jobId: 'job-1',
      emotionFilter: 'laugh',
      emotionScoringMethod: 'responses',
      aiAnalysis: true,
    });
  });

  it('EMOTION_FILTER が空白のみなら既定値になる', () => {
    expect(readBatchJobInput({ ...validEnv, EMOTION_FILTER: '   ' }).emotionFilter).toBe('any');
  });

  it.each(EMOTION_FILTERS)('EMOTION_FILTER = %s を読み取れる', (filter) => {
    expect(readBatchJobInput({ ...validEnv, EMOTION_FILTER: filter }).emotionFilter).toBe(filter);
  });

  it('不正な EMOTION_FILTER でエラーになる', () => {
    expect(() => readBatchJobInput({ ...validEnv, EMOTION_FILTER: 'invalid' })).toThrow(
      'EMOTION_FILTER の値が不正です'
    );
  });

  it('EMOTION_SCORING_METHOD 未設定・空白のみなら既定値 (responses) になる', () => {
    expect(readBatchJobInput(validEnv).emotionScoringMethod).toBe('responses');
    expect(
      readBatchJobInput({ ...validEnv, EMOTION_SCORING_METHOD: '   ' }).emotionScoringMethod
    ).toBe('responses');
  });

  it.each(EMOTION_SCORING_METHODS)('EMOTION_SCORING_METHOD = %s を読み取れる', (method) => {
    expect(
      readBatchJobInput({ ...validEnv, EMOTION_SCORING_METHOD: ` ${method} ` }).emotionScoringMethod
    ).toBe(method);
  });

  it('不正な EMOTION_SCORING_METHOD でエラーになる', () => {
    expect(() => readBatchJobInput({ ...validEnv, EMOTION_SCORING_METHOD: 'invalid' })).toThrow(
      'EMOTION_SCORING_METHOD の値が不正です'
    );
  });

  it('BATCH_COMMAND と JOB_ID の両方が未設定なら不足分をまとめて報告する', () => {
    expect(() => readBatchJobInput({})).toThrow(
      '必要な環境変数が設定されていません: BATCH_COMMAND, JOB_ID'
    );
  });

  it('JOB_ID のみ未設定ならその変数名だけ報告する', () => {
    expect(() => readBatchJobInput({ BATCH_COMMAND: 'extract', JOB_ID: '  ' })).toThrow(
      '必要な環境変数が設定されていません: JOB_ID'
    );
  });

  it('extract 以外の BATCH_COMMAND でエラーになる', () => {
    expect(() => readBatchJobInput({ ...validEnv, BATCH_COMMAND: 'split' })).toThrow(
      '必要な環境変数が設定されていません: BATCH_COMMAND'
    );
  });

  it.each(['job id', 'job/1', '../job', 'job.1'])('不正な JOB_ID "%s" でエラーになる', (jobId) => {
    expect(() => readBatchJobInput({ ...validEnv, JOB_ID: jobId })).toThrow('ジョブIDが不正です');
  });
});
