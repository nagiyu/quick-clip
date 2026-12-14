import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { COMMON_ERROR_MESSAGES } from '@nagiyu/common';
import HighlightsPage from '@/app/jobs/[jobId]/highlights/page';

/**
 * 復旧 API・有効期限・文字起こしへの呼び出しを、順番に消費するモックから切り離す
 *
 * 一覧・更新の応答を呼び出し順に並べるテストが、これらの呼び出しの分だけずれないようにする。
 */
const withAuxiliaryRoutes = (inner: jest.Mock): jest.Mock =>
  jest.fn((url: string, init?: RequestInit) => {
    if (typeof url === 'string' && url.endsWith('/highlights/recover')) {
      return Promise.resolve({ ok: true, json: async () => ({ recoveredHighlightIds: [] }) });
    }
    if (typeof url === 'string' && url.endsWith('/transcript')) {
      return Promise.resolve({ ok: true, json: async () => ({ segments: [] }) });
    }
    return inner(url, init);
  });

type JobBody = { status: string; expiresAt?: number; durationSec?: number };

/**
 * ジョブ取得 (`/api/jobs/job-1`) にだけ jobBody を返し、それ以外は inner に流す
 *
 * 見どころ一覧はジョブが COMPLETED と分かってから取るため、既定は COMPLETED を返す。
 * ジョブの取得が inner の順番消費の応答を奪わないよう、inner には流さない。
 */
const withJobRoute = (
  inner: jest.Mock,
  jobBody: JobBody = { status: 'COMPLETED', expiresAt: 0 }
): jest.Mock =>
  jest.fn((url: string, init?: RequestInit) => {
    if (url === '/api/jobs/job-1') {
      return Promise.resolve({ ok: true, status: 200, json: async () => jobBody });
    }
    return inner(url, init);
  });

describe('HighlightsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    // transcript エンドポイントのデフォルトモック（オーバーライドがない場合のフォールバック）
    global.fetch = withJobRoute(
      jest.fn().mockImplementation(async (url: string) => {
        if (typeof url === 'string' && url.includes('/transcript')) {
          return { ok: true, json: async () => ({ segments: [] }) };
        }
        return { ok: false };
      }) as jest.Mock
    );
  });

  it('初期状態は右パネルの一覧を表示し、左パネルはプレースホルダーを表示する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    expect(screen.getByText('クリップを選択してください')).toBeInTheDocument();
  });

  it('右パネルの行をクリックすると左パネルに詳細を表示する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
      'src',
      'https://example.com/h-1.mp4'
    );
    expect(screen.getByText('#1 | モーション')).toBeInTheDocument();
  });

  it('GENERATED の clipUrl を video 要素に反映して表示する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'accepted',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
      'src',
      'https://example.com/h-1.mp4'
    );
  });

  it('GENERATING 行クリックで左パネルにローディングを表示する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'volume',
              status: 'unconfirmed',
              clipStatus: 'GENERATING',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    expect(screen.getByText('クリップ生成中...')).toBeInTheDocument();
    expect(screen.queryByLabelText('見どころ動画プレビュー')).not.toBeInTheDocument();
  });

  it('FAILED 行クリックで左パネルにエラーとリトライボタンを表示する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'FAILED',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    expect(screen.getByText('クリップ生成に失敗しました')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'リトライ' })).toBeInTheDocument();
    expect(screen.queryByLabelText('見どころ動画プレビュー')).not.toBeInTheDocument();
  });

  it('FAILED 時のリトライボタン押下で regenerate API を呼び出す', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'FAILED',
                },
              ],
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATING',
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const retryButton = await screen.findByRole('button', { name: 'リトライ' });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/jobs/job-1/highlights/h-1/regenerate',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  it('GENERATED 以外の行でも全行クリック可能', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'PENDING',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    expect(screen.getByText('クリップ生成中...')).toBeInTheDocument();
  });

  it('右パネルの採否チップを表示する（未確認/使える/使えない）', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
            {
              highlightId: 'h-2',
              jobId: 'job-1',
              order: 2,
              startSec: 30,
              endSec: 40,
              source: 'volume',
              status: 'accepted',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-2.mp4',
            },
            {
              highlightId: 'h-3',
              jobId: 'job-1',
              order: 3,
              startSec: 50,
              endSec: 60,
              source: 'both',
              status: 'rejected',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-3.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('未確認')).toBeInTheDocument();
    });
    expect(screen.getByText('使える')).toBeInTheDocument();
    expect(screen.getByText('使えない')).toBeInTheDocument();
  });

  it('左パネルの採否ラジオで status を変更する', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'accepted',
              clipStatus: 'GENERATED',
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const acceptedRadio = await screen.findByRole('radio', { name: '使える' });
    fireEvent.click(acceptedRadio);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/jobs/job-1/highlights/h-1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ status: 'accepted' }),
        })
      );
    });
  });

  it('GENERATING がある間は 3 秒ごとにポーリングする', async () => {
    jest.useFakeTimers();

    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'GENERATING',
                },
              ],
            }),
          })
          .mockResolvedValue({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'GENERATING',
                },
              ],
            }),
          }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    // recover + highlights + expiresAt + transcript の 4 回
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    jest.advanceTimersByTime(3000);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(6);
    });
  });

  it('PENDING がある間は 3 秒ごとにポーリングする', async () => {
    jest.useFakeTimers();

    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'PENDING',
                },
              ],
            }),
          })
          .mockResolvedValue({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'PENDING',
                },
              ],
            }),
          }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    // recover + highlights + expiresAt + transcript の 4 回
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    jest.advanceTimersByTime(3000);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(6);
    });
  });

  it('PENDING も GENERATING もない場合はポーリングしない', async () => {
    jest.useFakeTimers();

    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'accepted',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    // recover + highlights + expiresAt + transcript の 4 回
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    jest.advanceTimersByTime(6000);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });
  });

  it('時刻入力中は PATCH を呼ばず、blur 時にのみ呼び出す', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 11,
              endSec: 20,
              status: 'accepted',
              clipStatus: 'GENERATING',
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const startInputs = await screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    fireEvent.change(startInputs[0], { target: { value: '0:11' } });

    // recover + highlights + expiresAt + transcript の 4 回（blur 前はPATCHしない）
    expect(global.fetch).toHaveBeenCalledTimes(4);

    fireEvent.blur(startInputs[0]);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(5);
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/jobs/job-1/highlights/h-1',
        expect.objectContaining({ method: 'PATCH' })
      );
    });
  });

  describe('時刻の分:秒表示と入力', () => {
    const setup = async (startSec: number, endSec: number) => {
      global.fetch = withJobRoute(
        withAuxiliaryRoutes(
          jest
            .fn()
            .mockResolvedValueOnce({
              ok: true,
              json: async () => ({
                highlights: [
                  {
                    highlightId: 'h-1',
                    jobId: 'job-1',
                    order: 1,
                    startSec,
                    endSec,
                    source: 'motion',
                    status: 'accepted',
                    clipStatus: 'GENERATED',
                    clipUrl: 'https://example.com/h-1.mp4',
                  },
                ],
              }),
            })
            .mockResolvedValue({ ok: false }) as jest.Mock
        )
      );
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);
      await waitFor(() => {
        expect(screen.getByText('#1')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByText('#1'));
      return screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    };

    it('一覧と入力欄に切り捨てた分:秒を表示し、列見出しに (秒) を付けない', async () => {
      const inputs = await setup(70.5, 3725);
      expect(screen.getByText('1:10〜1:02:05')).toBeInTheDocument();
      expect(screen.getByText('開始〜終了')).toBeInTheDocument();
      expect(inputs[0]).toHaveValue('1:10');
      expect(inputs[1]).toHaveValue('1:02:05');
    });

    it('端数のある値を表示のまま変えずにフォーカスを外しても PATCH しない', async () => {
      const inputs = await setup(70.5, 80);
      fireEvent.focus(inputs[0]);
      fireEvent.blur(inputs[0]);
      await act(async () => {});
      // recover + highlights + expiresAt + transcript の 4 回
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    it('不正な入力は元の表示に戻し、PATCH しない', async () => {
      const inputs = await setup(70.5, 80);
      fireEvent.change(inputs[0], { target: { value: '1:75' } });
      fireEvent.blur(inputs[0]);
      await waitFor(() => {
        expect(inputs[0]).toHaveValue('1:10');
      });
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });

    it('秒の数値でも入力でき、その秒数で PATCH する', async () => {
      const inputs = await setup(10, 100);
      fireEvent.change(inputs[0], { target: { value: '70' } });
      fireEvent.blur(inputs[0]);
      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/jobs/job-1/highlights/h-1',
          expect.objectContaining({ body: JSON.stringify({ startSec: 70, endSec: 100 }) })
        );
      });
    });
  });

  it('開始時刻が終了時刻以上の入力はエラー表示し、PATCHを呼ばない', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const startInputs = await screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    fireEvent.change(startInputs[0], { target: { value: '0:20' } });
    fireEvent.blur(startInputs[0]);

    await waitFor(() => {
      expect(screen.getByText('開始時刻は終了時刻より小さくしてください')).toBeInTheDocument();
      // recover + highlights + expiresAt + transcript の 4 回（PATCHなし）
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });
  });

  it('動画の長さを超える終了の入力は入力前の値に戻し、PATCHを呼ばない', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      ),
      { status: 'COMPLETED', expiresAt: 0, durationSec: 60 }
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const inputs = await screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    const endInput = inputs[1] as HTMLInputElement;
    fireEvent.change(endInput, { target: { value: '1:01' } });
    fireEvent.blur(endInput);

    await waitFor(() => {
      expect(endInput.value).toBe('0:20');
    });
    // recover + highlights + expiresAt + transcript の 4 回（PATCHなし）
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });

  it('動画の長さを超える開始の入力は入力前の値に戻し、PATCHを呼ばない', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      ),
      { status: 'COMPLETED', expiresAt: 0, durationSec: 60 }
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const inputs = await screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    const startInput = inputs[0] as HTMLInputElement;
    fireEvent.change(startInput, { target: { value: '1:01' } });
    fireEvent.blur(startInput);

    await waitFor(() => {
      expect(startInput.value).toBe('0:10');
    });
    // recover + highlights + expiresAt + transcript の 4 回（PATCHなし）
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });

  it('動画の長さちょうどの終了は受け付けて PATCH を送る', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      ),
      { status: 'COMPLETED', expiresAt: 0, durationSec: 60 }
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const inputs = await screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    fireEvent.change(inputs[1], { target: { value: '1:00' } });
    fireEvent.blur(inputs[1]);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/jobs/job-1/highlights/h-1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ startSec: 10, endSec: 60 }),
        })
      );
    });
  });

  it('時刻更新API失敗時は入力値を元に戻し、更新失敗メッセージを表示する', async () => {
    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
              ],
            }),
          })
          .mockResolvedValueOnce({
            ok: false,
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('#1'));

    const startInputs = await screen.findAllByRole('textbox', { name: /^(開始|終了)$/ });
    fireEvent.change(startInputs[0], { target: { value: '0:11' } });
    fireEvent.blur(startInputs[0]);

    await waitFor(() => {
      expect(screen.getByText('見どころの更新に失敗しました')).toBeInTheDocument();
      expect(startInputs[0]).toHaveValue('0:10');
      // recover + highlights + expiresAt + transcript + PATCH の 5 回
      expect(global.fetch).toHaveBeenCalledTimes(5);
    });
  });

  describe('ZIP ボタンの無効理由', () => {
    const mockList = (clipStatuses: string[]) => {
      global.fetch = withJobRoute(
        jest.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            highlights: clipStatuses.map((clipStatus, index) => ({
              highlightId: `h-${index + 1}`,
              jobId: 'job-1',
              order: index + 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'accepted',
              clipStatus,
            })),
          }),
        }) as jest.Mock
      );
    };

    it('採用クリップに FAILED があるとき、失敗の理由を表示してボタンを無効にする', async () => {
      mockList(['GENERATED', 'FAILED']);
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText(/生成に失敗したクリップが採用されています/)).toBeVisible();
      expect(screen.getByRole('button', { name: 'ZIP ダウンロード' })).toBeDisabled();
    });

    it('採用クリップに PENDING/GENERATING があるとき、待つよう理由を表示する', async () => {
      mockList(['GENERATED', 'GENERATING']);
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText('クリップの生成が終わるまでお待ちください')).toBeVisible();
      expect(screen.getByRole('button', { name: 'ZIP ダウンロード' })).toBeDisabled();
    });

    it('FAILED と GENERATING の両方があるときは失敗の理由を優先する', async () => {
      mockList(['PENDING', 'FAILED']);
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText(/生成に失敗したクリップが採用されています/)).toBeVisible();
      expect(screen.queryByText('クリップの生成が終わるまでお待ちください')).toBeNull();
    });

    it('すべて GENERATED なら理由を表示せずボタンを有効にする', async () => {
      mockList(['GENERATED']);
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'ZIP ダウンロード' })).toBeEnabled();
      });
      expect(screen.queryByText(/生成に失敗したクリップ/)).toBeNull();
      expect(screen.queryByText(/お待ちください/)).toBeNull();
    });
  });

  describe('ジョブの状態による表示', () => {
    const job =
      (status: number, body: unknown = {}) =>
      async () => ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      });

    // 404 や通信エラーなど、ジョブ取得の応答そのものを変えたいので withJobRoute は使わず振り分ける
    const installFetch = (jobHandler: () => Promise<unknown>) => {
      const fetchMock = jest.fn().mockImplementation(async (url: string) => {
        if (url === '/api/jobs/job-1') {
          return jobHandler();
        }
        if (url.endsWith('/highlights')) {
          return { ok: true, json: async () => ({ highlights: [] }) };
        }
        return { ok: true, json: async () => ({}) };
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      return fetchMock;
    };

    const requestedUrls = (fetchMock: jest.Mock): string[] =>
      fetchMock.mock.calls.map((call) => call[0] as string);

    it('404 ならジョブが見つからない旨だけを表示し、一覧を取りに行かない', async () => {
      const fetchMock = installFetch(job(404));
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText(COMMON_ERROR_MESSAGES.JOB_NOT_FOUND)).toBeVisible();
      expect(screen.queryByText('見どころが検出されませんでした')).toBeNull();
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/highlights'))).toBe(false);
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/recover'))).toBe(false);
    });

    it('404 以外の失敗なら取得失敗だけを表示する', async () => {
      const fetchMock = installFetch(job(500));
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText('ジョブ情報の取得に失敗しました')).toBeVisible();
      expect(screen.queryByText('見どころが検出されませんでした')).toBeNull();
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/highlights'))).toBe(false);
    });

    it('ジョブ取得が通信エラーでも取得失敗だけを表示する', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const fetchMock = installFetch(async () => {
        throw new Error('network');
      });
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText('ジョブ情報の取得に失敗しました')).toBeVisible();
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/highlights'))).toBe(false);
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/recover'))).toBe(false);
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/transcript'))).toBe(false);
      warnSpy.mockRestore();
    });

    it.each([
      ['PENDING', 'まだ処理が終わっていません'],
      ['PROCESSING', 'まだ処理が終わっていません'],
      ['FAILED', '処理に失敗しました'],
    ])('%s なら案内と処理中画面へのリンクを表示し、一覧を取りに行かない', async (status, text) => {
      const fetchMock = installFetch(job(200, { status, expiresAt: 0 }));
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText(text)).toBeVisible();
      expect(screen.getByRole('link', { name: '処理状況を確認する' })).toHaveAttribute(
        'href',
        '/jobs/job-1'
      );
      expect(screen.queryByText('見どころが検出されませんでした')).toBeNull();
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/highlights'))).toBe(false);
      expect(requestedUrls(fetchMock).some((url) => url.endsWith('/recover'))).toBe(false);
    });

    it('COMPLETED で 0 件なら「検出されませんでした」を表示する', async () => {
      installFetch(job(200, { status: 'COMPLETED', expiresAt: 0 }));
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText('見どころが検出されませんでした')).toBeVisible();
    });

    it('一覧の取得に失敗したときは「検出されませんでした」を同時に表示しない', async () => {
      global.fetch = withJobRoute(
        jest.fn().mockImplementation(async (url: string) => {
          if (url.endsWith('/highlights')) {
            return { ok: false, status: 500 };
          }
          return { ok: true, json: async () => ({}) };
        }) as jest.Mock
      );
      render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

      expect(await screen.findByText('見どころ一覧の取得に失敗しました')).toBeVisible();
      expect(screen.queryByText('見どころが検出されませんでした')).toBeNull();
    });
  });

  it('採用クリップに GENERATED 以外が含まれる場合はダウンロードボタンを無効化する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'accepted',
              clipStatus: 'GENERATING',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'ZIP ダウンロード' })).toBeDisabled();
    });
  });

  it('採用0件の場合はダウンロードボタンを無効化する', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'ZIP ダウンロード' })).toBeDisabled();
    });
  });

  it('ポーリング後も選択中 GENERATED クリップの video src を保持する', async () => {
    jest.useFakeTimers();

    global.fetch = withJobRoute(
      withAuxiliaryRoutes(
        jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1-url-1.mp4',
                },
                {
                  highlightId: 'h-2',
                  jobId: 'job-1',
                  order: 2,
                  startSec: 30,
                  endSec: 40,
                  source: 'volume',
                  status: 'accepted',
                  clipStatus: 'GENERATING',
                },
              ],
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1-url-2.mp4',
                },
                {
                  highlightId: 'h-2',
                  jobId: 'job-1',
                  order: 2,
                  startSec: 30,
                  endSec: 40,
                  source: 'volume',
                  status: 'accepted',
                  clipStatus: 'GENERATING',
                },
              ],
            }),
          })
          .mockResolvedValue({ ok: false }) as jest.Mock
      )
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    await waitFor(() => {
      expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
        'src',
        'https://example.com/h-1-url-1.mp4'
      );
    });

    act(() => {
      jest.advanceTimersByTime(3000);
    });

    await waitFor(() => {
      // 初回 4 回 + ポーリング (recover + highlights) = 6 回
      expect(global.fetch).toHaveBeenCalledTimes(6);
      expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
        'src',
        'https://example.com/h-1-url-1.mp4'
      );
    });
  });

  it('時刻調整後にポーリングで即 GENERATED が返った場合、新しいクリップ URL を video src に反映する', async () => {
    jest.useFakeTimers();

    // URL ベースでレスポンスを振り分ける（呼び出し順序に依存しない方式）
    const innerFetch = jest.fn();
    global.fetch = withJobRoute(innerFetch);

    // highlights（初回）のみ成功レスポンスを返し、PATCH や poll のために上書き
    let highlightsFetchCount = 0;
    let patchDone = false;
    innerFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      if (typeof url === 'string' && url.endsWith('/highlights/recover')) {
        return { ok: true, json: async () => ({ recoveredHighlightIds: [] }) };
      }
      if (typeof url === 'string' && url.includes('/transcript')) {
        return { ok: true, json: async () => ({ segments: [] }) };
      }
      if (
        typeof url === 'string' &&
        url.includes('/api/jobs/job-1/highlights/h-1') &&
        options?.method === 'PATCH'
      ) {
        patchDone = true;
        return {
          ok: true,
          json: async () => ({
            highlightId: 'h-1',
            jobId: 'job-1',
            order: 1,
            startSec: 11,
            endSec: 20,
            source: 'motion',
            status: 'unconfirmed',
            clipStatus: 'GENERATING',
          }),
        };
      }
      if (
        typeof url === 'string' &&
        url.includes('/api/jobs/job-1/highlights') &&
        !url.includes('/h-1')
      ) {
        highlightsFetchCount++;
        if (highlightsFetchCount === 1) {
          return {
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1-old.mp4',
                },
              ],
            }),
          };
        }
        if (patchDone) {
          return {
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 11,
                  endSec: 20,
                  source: 'motion',
                  status: 'unconfirmed',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1-new.mp4',
                },
              ],
            }),
          };
        }
      }
      return { ok: false };
    });

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    await waitFor(() => {
      expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
        'src',
        'https://example.com/h-1-old.mp4'
      );
    });

    // Adjust start time
    const startInputs = screen.getAllByRole('textbox', { name: /^(開始|終了)$/ });
    fireEvent.change(startInputs[0], { target: { value: '0:11' } });
    fireEvent.blur(startInputs[0]);

    // After PATCH returns GENERATING, spinner is shown and video is hidden
    await waitFor(() => {
      expect(screen.getByText('クリップ生成中...')).toBeInTheDocument();
      expect(screen.queryByLabelText('見どころ動画プレビュー')).not.toBeInTheDocument();
    });

    // Advance timer to trigger polling
    act(() => {
      jest.advanceTimersByTime(3000);
    });

    // After polling returns GENERATED with new URL, video should show new URL
    await waitFor(() => {
      expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
        'src',
        'https://example.com/h-1-new.mp4'
      );
    });
  });

  it('GENERATING から GENERATED に遷移したクリップの clipUrl を選択時の video src に反映する', async () => {
    jest.useFakeTimers();

    // URL ベースでレスポンスを振り分ける（呼び出し順序に依存しない方式）
    let highlightsFetchCount = 0;
    global.fetch = withJobRoute(
      jest.fn().mockImplementation(async (url: string) => {
        if (typeof url === 'string' && url.endsWith('/highlights/recover')) {
          return { ok: true, json: async () => ({ recoveredHighlightIds: [] }) };
        }
        if (typeof url === 'string' && url.includes('/transcript')) {
          return { ok: true, json: async () => ({ segments: [] }) };
        }
        if (
          typeof url === 'string' &&
          url.includes('/api/jobs/job-1/highlights') &&
          !url.includes('/h-')
        ) {
          highlightsFetchCount++;
          if (highlightsFetchCount === 1) {
            return {
              ok: true,
              json: async () => ({
                highlights: [
                  {
                    highlightId: 'h-1',
                    jobId: 'job-1',
                    order: 1,
                    startSec: 10,
                    endSec: 20,
                    source: 'motion',
                    status: 'accepted',
                    clipStatus: 'GENERATED',
                    clipUrl: 'https://example.com/h-1.mp4',
                  },
                  {
                    highlightId: 'h-2',
                    jobId: 'job-1',
                    order: 2,
                    startSec: 30,
                    endSec: 40,
                    source: 'volume',
                    status: 'accepted',
                    clipStatus: 'GENERATING',
                  },
                ],
              }),
            };
          }
          return {
            ok: true,
            json: async () => ({
              highlights: [
                {
                  highlightId: 'h-1',
                  jobId: 'job-1',
                  order: 1,
                  startSec: 10,
                  endSec: 20,
                  source: 'motion',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-1.mp4',
                },
                {
                  highlightId: 'h-2',
                  jobId: 'job-1',
                  order: 2,
                  startSec: 30,
                  endSec: 40,
                  source: 'volume',
                  status: 'accepted',
                  clipStatus: 'GENERATED',
                  clipUrl: 'https://example.com/h-2.mp4',
                },
              ],
            }),
          };
        }
        return { ok: false };
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#1'));

    await waitFor(() => {
      expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
        'src',
        'https://example.com/h-1.mp4'
      );
    });

    act(() => {
      jest.advanceTimersByTime(3000);
    });

    await waitFor(() => {
      // 初回 4 回 + ポーリング (recover + highlights) = 6 回
      expect(global.fetch).toHaveBeenCalledTimes(6);
    });

    fireEvent.click(screen.getByText('#2'));
    await waitFor(() => {
      expect(screen.getByLabelText('見どころ動画プレビュー')).toHaveAttribute(
        'src',
        'https://example.com/h-2.mp4'
      );
    });
  });
  it('デフォルト状態では抽出根拠列が非表示である', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    expect(screen.queryByText('抽出根拠')).not.toBeInTheDocument();
    expect(screen.queryByText('モーション')).not.toBeInTheDocument();
  });

  it('列設定ボタンをクリックするとポップオーバーが開く', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '列設定' }));

    expect(screen.getByRole('checkbox', { name: '抽出根拠' })).toBeInTheDocument();
  });

  it('抽出根拠チェックをONにするとテーブルに列が追加される', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
            {
              highlightId: 'h-2',
              jobId: 'job-1',
              order: 2,
              startSec: 30,
              endSec: 40,
              source: 'volume',
              status: 'accepted',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-2.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '列設定' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '抽出根拠' }));

    // 抽出根拠ラベルがテーブル本体に表示される（ポップオーバーには存在しない値）
    expect(screen.getByText('モーション')).toBeInTheDocument();
    expect(screen.getByText('音量')).toBeInTheDocument();
  });

  it('抽出根拠チェックをOFFにするとテーブルから列が非表示になる', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
              clipUrl: 'https://example.com/h-1.mp4',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    // まずONにする
    fireEvent.click(screen.getByRole('button', { name: '列設定' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '抽出根拠' }));
    expect(screen.getByText('モーション')).toBeInTheDocument();

    // 再度クリックしてOFFにする
    fireEvent.click(screen.getByRole('checkbox', { name: '抽出根拠' }));
    expect(screen.queryByText('モーション')).not.toBeInTheDocument();
  });

  it('hasPendingOrGenerating = true のとき「X / Y 件生成済」が表示される', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
            },
            {
              highlightId: 'h-2',
              jobId: 'job-1',
              order: 2,
              startSec: 30,
              endSec: 40,
              source: 'volume',
              status: 'unconfirmed',
              clipStatus: 'PENDING',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('1 / 2 件生成済')).toBeInTheDocument();
    });
  });

  it('失敗したクリップがあるとき「件生成済」に失敗の件数を足す', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
            },
            {
              highlightId: 'h-2',
              jobId: 'job-1',
              order: 2,
              startSec: 30,
              endSec: 40,
              source: 'volume',
              status: 'unconfirmed',
              clipStatus: 'FAILED',
            },
            {
              highlightId: 'h-3',
              jobId: 'job-1',
              order: 3,
              startSec: 50,
              endSec: 60,
              source: 'volume',
              status: 'unconfirmed',
              clipStatus: 'GENERATING',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('1 / 3 件生成済・失敗 1 件')).toBeInTheDocument();
    });
  });

  it('hasPendingOrGenerating = false のとき「件生成済」が表示されない', async () => {
    global.fetch = withJobRoute(
      jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          highlights: [
            {
              highlightId: 'h-1',
              jobId: 'job-1',
              order: 1,
              startSec: 10,
              endSec: 20,
              source: 'motion',
              status: 'unconfirmed',
              clipStatus: 'GENERATED',
            },
          ],
        }),
      }) as jest.Mock
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText('#1')).toBeInTheDocument();
    });

    expect(screen.queryByText(/件生成済/)).not.toBeInTheDocument();
  });

  it('有効期限がフェッチされて表示される', async () => {
    // URL ベースでレスポンスを振り分ける（呼び出し順序に依存しない方式）
    global.fetch = withJobRoute(
      jest.fn().mockImplementation(async (url: string) => {
        if (typeof url === 'string' && url.includes('/transcript')) {
          return { ok: true, json: async () => ({ segments: [] }) };
        }
        return {
          ok: true,
          json: async () => ({
            highlights: [
              {
                highlightId: 'h-1',
                jobId: 'job-1',
                order: 1,
                startSec: 10,
                endSec: 20,
                source: 'motion',
                status: 'unconfirmed',
                clipStatus: 'GENERATED',
              },
            ],
          }),
        };
      }) as jest.Mock,
      { status: 'COMPLETED', expiresAt: 1700000000000 }
    );

    render(<HighlightsPage params={Promise.resolve({ jobId: 'job-1' })} />);

    await waitFor(() => {
      expect(screen.getByText(/データの有効期限:/)).toBeInTheDocument();
      // expiresAt はミリ秒として扱う (秒として 1000 倍すると遠い未来の日付になる)
      // 実行環境の TZ に依存せず JST (2023-11-14T22:13:20Z = 2023/11/15 07:13:20) で表示される
      expect(screen.getByText(/2023\/11\/15 07:13:20/)).toBeInTheDocument();
    });
  });
});
