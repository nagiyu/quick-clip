import { expect, test, type Page } from '@playwright/test';

type MockHighlight = {
  highlightId: string;
  jobId: string;
  order: number;
  startSec: number;
  endSec: number;
  source: 'motion' | 'volume' | 'emotion' | 'both';
  status: 'unconfirmed' | 'accepted' | 'rejected';
  clipStatus: 'PENDING' | 'GENERATING' | 'GENERATED' | 'FAILED';
  clipUrl?: string;
};

type MockSegment = { start: number; end: number; text: string };

type MockOptions = {
  jobStatus?: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  jobHttpStatus?: number;
  highlights?: MockHighlight[];
  segments?: MockSegment[];
  /** PATCH への応答。undefined のときは body を現在値へ反映して 200 を返す */
  onPatch?: (
    current: MockHighlight,
    body: Partial<MockHighlight>
  ) => { status: number; body?: unknown };
  /** regenerate への応答 */
  onRegenerate?: (current: MockHighlight) => { status: number; body?: unknown };
};

function makeHighlight(jobId: string, order: number, overrides: Partial<MockHighlight> = {}) {
  return {
    highlightId: `h-${order}`,
    jobId,
    order,
    startSec: order * 100,
    endSec: order * 100 + 10,
    source: 'motion',
    status: 'unconfirmed',
    clipStatus: 'GENERATED',
    clipUrl: `https://example.com/clip-h-${order}.mp4`,
    ...overrides,
  } satisfies MockHighlight;
}

/**
 * ジョブ ID 配下の API をひとつのハンドラでまとめてモックする。
 * 呼び出しの回数や内容を後から確かめるため、状態と記録を返す
 */
async function mockApi(page: Page, jobId: string, options: MockOptions = {}) {
  const highlights = options.highlights ?? [];
  const calls = { list: 0, patch: [] as unknown[], regenerate: 0, download: 0 };
  const pattern = new RegExp(`/api/jobs/${jobId}(/.*)?$`);

  await page.route(pattern, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/jobs/${jobId}`, '');
    const json = (status: number, body: unknown = {}) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '') {
      if (options.jobHttpStatus && options.jobHttpStatus !== 200) {
        return json(options.jobHttpStatus, { message: 'error' });
      }
      return json(200, {
        jobId,
        status: options.jobStatus ?? 'COMPLETED',
        expiresAt: Date.now() + 86400 * 1000,
      });
    }
    if (path === '/transcript') {
      return json(200, { segments: options.segments ?? [] });
    }
    if (path === '/highlights/recover') {
      return json(200, { recoveredHighlightIds: [] });
    }
    if (path === '/highlights') {
      calls.list += 1;
      return json(200, { highlights });
    }
    if (path === '/download') {
      calls.download += 1;
      return json(200, {});
    }

    const match = path.match(/^\/highlights\/([^/]+)(\/regenerate)?$/);
    const index = highlights.findIndex((item) => item.highlightId === match?.[1]);
    if (!match || index < 0) {
      return json(404, { message: 'not found' });
    }
    const current = highlights[index];

    if (match[2]) {
      calls.regenerate += 1;
      const result = options.onRegenerate?.(current) ?? { status: 200, body: current };
      if (result.status === 200) {
        highlights[index] = result.body as MockHighlight;
      }
      return json(result.status, result.body);
    }

    const body = request.postDataJSON() as Partial<MockHighlight>;
    calls.patch.push(body);
    const result = options.onPatch?.(current, body) ?? {
      status: 200,
      body: { ...current, ...body },
    };
    if (result.status === 200) {
      highlights[index] = result.body as MockHighlight;
    }
    return json(result.status, result.body);
  });

  return { highlights, calls };
}

const startInput = (page: Page) => page.getByRole('textbox', { name: '開始', exact: true });
const endInput = (page: Page) => page.getByRole('textbox', { name: '終了', exact: true });

test.describe('QuickClip 見どころ確認画面', () => {
  test.use({ serviceWorkers: 'block' });

  test('開始が終了以上の時刻を入れるとメッセージが出て入力が元に戻る', async ({ page }) => {
    const jobId = 'e2e-hl-range-invalid';
    const { calls } = await mockApi(page, jobId, {
      highlights: [makeHighlight(jobId, 1, { startSec: 10, endSec: 20 })],
    });

    await page.goto(`/jobs/${jobId}/highlights`);
    await page.getByText('#1').click();

    // blur で確定する画面のため、入力後に Tab で外す
    await startInput(page).fill('0:20');
    await startInput(page).press('Tab');

    await expect(page.getByText('開始時刻は終了時刻より小さくしてください')).toBeVisible();
    await expect(startInput(page)).toHaveValue('0:10');

    // 終了側から開始以下にした場合も同じ扱い
    await endInput(page).fill('0:05');
    await endInput(page).press('Tab');
    await expect(endInput(page)).toHaveValue('0:20');
    await expect(startInput(page)).toHaveValue('0:10');
    // 範囲が不正なときはサーバーへ送らない
    expect(calls.patch).toHaveLength(0);
  });

  test('時刻を変えると作り直し中は入力が止まり、採否が未確認に戻る', async ({ page }) => {
    const jobId = 'e2e-hl-regenerating';
    const { highlights } = await mockApi(page, jobId, {
      highlights: [makeHighlight(jobId, 1, { startSec: 10, endSec: 20, status: 'accepted' })],
      // サーバーは時刻の変更で採否を未確認に戻し、クリップを作り直す
      onPatch: (current, body) => ({
        status: 200,
        body: { ...current, ...body, status: 'unconfirmed', clipStatus: 'GENERATING' },
      }),
    });

    await page.goto(`/jobs/${jobId}/highlights`);
    await page.getByText('#1').click();
    await expect(page.getByRole('radio', { name: '使える' })).toBeChecked();
    await expect(startInput(page)).toBeEnabled();

    await endInput(page).fill('0:30');
    await endInput(page).press('Tab');

    await expect(startInput(page)).toBeDisabled();
    await expect(endInput(page)).toBeDisabled();
    await expect(page.getByRole('radio', { name: '未確認' })).toBeChecked();
    await expect(page.getByText('クリップ生成中...')).toBeVisible();

    // ポーリングで GENERATED が返れば、入力が使えるように戻る
    highlights[0] = { ...highlights[0], clipStatus: 'GENERATED' };
    await expect(endInput(page)).toBeEnabled({ timeout: 10_000 });
    await expect(endInput(page)).toHaveValue('0:30');
  });

  test('更新が 409 で断られると一覧を取り直してメッセージを出す', async ({ page }) => {
    const jobId = 'e2e-hl-conflict';
    const { calls, highlights } = await mockApi(page, jobId, {
      highlights: [makeHighlight(jobId, 1, { startSec: 10, endSec: 20 })],
      onPatch: () => ({ status: 409, body: { message: 'generating' } }),
    });

    await page.goto(`/jobs/${jobId}/highlights`);
    await page.getByText('#1').click();
    await expect(startInput(page)).toBeEnabled();
    const listBefore = calls.list;

    // サーバー側ではすでに作り直し中だった、という状況を作る
    highlights[0] = { ...highlights[0], clipStatus: 'GENERATING' };
    await startInput(page).fill('0:05');
    await startInput(page).press('Tab');

    await expect(
      page.getByText('クリップを作り直している最中のため、変更できません')
    ).toBeVisible();
    expect(calls.list).toBeGreaterThan(listBefore);
    // 取り直した一覧の状態に合わせて入力が止まり、入力は元の値に戻る
    await expect(startInput(page)).toBeDisabled();
    await expect(startInput(page)).toHaveValue('0:10');
  });

  test('失敗したクリップをリトライすると regenerate が呼ばれて表示が変わる', async ({ page }) => {
    const jobId = 'e2e-hl-retry';
    const { calls } = await mockApi(page, jobId, {
      highlights: [makeHighlight(jobId, 1, { clipStatus: 'FAILED', clipUrl: undefined })],
      onRegenerate: (current) => ({ status: 200, body: { ...current, clipStatus: 'GENERATING' } }),
    });

    await page.goto(`/jobs/${jobId}/highlights`);
    await page.getByText('#1').click();
    await expect(page.getByText('クリップ生成に失敗しました')).toBeVisible();

    await page.getByRole('button', { name: 'リトライ' }).click();

    await expect(page.getByText('クリップ生成中...')).toBeVisible();
    await expect(page.getByText('クリップ生成に失敗しました')).toBeHidden();
    await expect(page.getByRole('button', { name: 'リトライ' })).toBeHidden();
    expect(calls.regenerate).toBe(1);
  });

  test('採用したクリップが失敗しているとき ZIP を押せず理由が出る', async ({ page }) => {
    const jobId = 'e2e-hl-zip-failed';
    await mockApi(page, jobId, {
      highlights: [
        makeHighlight(jobId, 1, { status: 'accepted', clipStatus: 'FAILED', clipUrl: undefined }),
        // 生成待ちも混ざるときは、人の操作が要る失敗の理由を優先して出す
        makeHighlight(jobId, 2, { status: 'accepted', clipStatus: 'PENDING', clipUrl: undefined }),
      ],
    });

    await page.goto(`/jobs/${jobId}/highlights`);

    await expect(page.getByRole('button', { name: 'ZIP ダウンロード' })).toBeDisabled();
    await expect(
      page.getByText(
        '生成に失敗したクリップが採用されています。リトライするか、採用を外してください'
      )
    ).toBeVisible();
    await expect(page.getByText('クリップの生成が終わるまでお待ちください')).toBeHidden();
  });

  test('採用したクリップが生成待ちのとき ZIP を押せず理由が出る', async ({ page }) => {
    const jobId = 'e2e-hl-zip-pending';
    await mockApi(page, jobId, {
      highlights: [
        makeHighlight(jobId, 1, { status: 'accepted' }),
        makeHighlight(jobId, 2, {
          status: 'accepted',
          clipStatus: 'GENERATING',
          clipUrl: undefined,
        }),
      ],
    });

    await page.goto(`/jobs/${jobId}/highlights`);

    await expect(page.getByRole('button', { name: 'ZIP ダウンロード' })).toBeDisabled();
    await expect(page.getByText('クリップの生成が終わるまでお待ちください')).toBeVisible();
    await expect(page.getByText('生成に失敗したクリップが採用されています')).toBeHidden();
  });

  test('ジョブが処理中のときは一覧を取らず案内を出す', async ({ page }) => {
    const jobId = 'e2e-hl-job-processing';
    const { calls } = await mockApi(page, jobId, { jobStatus: 'PROCESSING' });

    await page.goto(`/jobs/${jobId}/highlights`);

    await expect(page.getByText('まだ処理が終わっていません')).toBeVisible();
    await expect(page.getByRole('link', { name: '処理状況を確認する' })).toHaveAttribute(
      'href',
      `/jobs/${jobId}`
    );
    await expect(page.getByText('見どころを取得しています...')).toBeHidden();
    expect(calls.list).toBe(0);
  });

  test('ジョブが失敗しているときは失敗の案内を出す', async ({ page }) => {
    const jobId = 'e2e-hl-job-failed';
    await mockApi(page, jobId, { jobStatus: 'FAILED' });

    await page.goto(`/jobs/${jobId}/highlights`);

    await expect(page.getByText('処理に失敗しました')).toBeVisible();
    await expect(page.getByRole('link', { name: '処理状況を確認する' })).toBeVisible();
  });

  test('ジョブが見つからないとき (404) はその旨を出す', async ({ page }) => {
    const jobId = 'e2e-hl-job-404';
    await mockApi(page, jobId, { jobHttpStatus: 404 });

    await page.goto(`/jobs/${jobId}/highlights`);

    await expect(page.getByText('指定されたジョブが見つかりません')).toBeVisible();
    await expect(page.getByText('見どころを取得しています...')).toBeHidden();
  });

  test('見どころが 0 件のときは検出されなかった旨を出す', async ({ page }) => {
    const jobId = 'e2e-hl-empty';
    await mockApi(page, jobId, { highlights: [] });

    await page.goto(`/jobs/${jobId}/highlights`);

    await expect(page.getByText('見どころが検出されませんでした')).toBeVisible();
    await expect(page.getByRole('button', { name: 'ZIP ダウンロード' })).toBeHidden();
  });

  test('文字起こしは選んだ見どころの区間に重なるものだけを出す', async ({ page }) => {
    const jobId = 'e2e-hl-transcript';
    await mockApi(page, jobId, {
      highlights: [
        makeHighlight(jobId, 1, { startSec: 10, endSec: 20 }),
        makeHighlight(jobId, 2, { startSec: 30, endSec: 40 }),
      ],
      segments: [
        { start: 0, end: 10, text: '区間の前 (終端が開始と同じ)' },
        { start: 8, end: 12, text: '最初の見どころにかかる' },
        { start: 15, end: 18, text: '最初の見どころの中' },
        { start: 20, end: 25, text: '区間の後 (始端が終了と同じ)' },
        { start: 35, end: 38, text: '二つ目の見どころの中' },
      ],
    });

    await page.goto(`/jobs/${jobId}/highlights`);

    // この画面の対象は PC だけで、モバイル幅では左の詳細パネルの幅が 0 になり、文字が visible と判定されない。
    // E2E はモバイルのデバイスでも流れるため、出す・出さないは DOM にあるかで確かめる
    // 選ぶ前は文字起こしを出さない
    await expect(page.getByText('クリップを選択してください')).toHaveCount(1);
    await expect(page.getByText('文字起こし:')).toHaveCount(0);

    await page.getByText('#1').click();
    await expect(page.getByText('文字起こし:')).toHaveCount(1);
    await expect(page.getByText('最初の見どころにかかる')).toHaveCount(1);
    await expect(page.getByText('最初の見どころの中')).toHaveCount(1);
    await expect(page.getByText('区間の前 (終端が開始と同じ)')).toHaveCount(0);
    await expect(page.getByText('区間の後 (始端が終了と同じ)')).toHaveCount(0);
    await expect(page.getByText('二つ目の見どころの中')).toHaveCount(0);

    await page.getByText('#2').click();
    await expect(page.getByText('二つ目の見どころの中')).toHaveCount(1);
    await expect(page.getByText('最初の見どころの中')).toHaveCount(0);
  });
});
