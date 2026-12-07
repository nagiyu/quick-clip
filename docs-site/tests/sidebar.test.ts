import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SIDEBAR_EXCLUDED } from '../src/constants';
import { buildSidebar, escapeInterpolation } from '../src/sidebar';

describe('escapeInterpolation', () => {
  it('Vue の補間記号を文字参照にする', () => {
    expect(escapeInterpolation('sx={{ a }}')).toBe('sx=&#123;&#123; a &#125;&#125;');
  });
});

describe('配置から作る木', () => {
  let docs: string;

  const write = (path: string, body: string) => {
    mkdirSync(join(docs, path, '..'), { recursive: true });
    writeFileSync(join(docs, path), body);
  };

  const layout = {
    patterns: [
      'README.md',
      'requirements/purpose.md',
      'requirements/use-cases/<name>.md',
      'specs/deploy.md',
      'specs/screen/<name>.md',
      'specs/lib/<package>/<name>.md',
      'specs/ci/<name>.md',
    ],
    template: '_template',
    labels: {
      requirements: '要件',
      'purpose.md': '目的',
      'use-cases': 'ユースケース',
      specs: '仕様',
      'deploy.md': 'デプロイ先',
      screen: '画面',
      lib: 'ライブラリ',
      ci: 'CI',
    },
  };

  beforeEach(() => {
    docs = mkdtempSync(join(tmpdir(), 'docs-site-'));
    write('layout.json', JSON.stringify(layout));
    write('README.md', '# トップ\n');
    write('requirements/purpose.md', '---\nsources: []\n---\n本文のみ\n');
    write('requirements/use-cases/zeta.md', '# 後ろのユースケース\n');
    write('requirements/use-cases/alpha.md', '# 先のユースケース\n');
    write('specs/screen/home.md', '# ホーム画面\n');
    write('specs/deploy.md', '# デプロイ\n');
    write('specs/lib/common/logging.md', '# ログ\n');
    write('specs/ci/docs.md', '# docs の検査\n');
    write('_template/specs/deploy.md', '# 雛形\n');
  });

  afterEach(() => rmSync(docs, { recursive: true, force: true }));

  const run = () => buildSidebar(docs, []);

  it('先頭にホームを置き、docs 直下の章を patterns の順に続ける', () => {
    expect(run().map((item) => item.text)).toEqual(['はじめに', '要件', '仕様']);
    expect(run()[0]).toEqual({ text: 'はじめに', link: '/' });
  });

  it('章の下に配置の木を置き、同じ形に当たるものは名前順にする', () => {
    expect(run()[1]).toEqual({
      text: '要件',
      collapsed: false,
      items: [
        { text: '目的', link: '/requirements/purpose' },
        {
          text: 'ユースケース',
          collapsed: false,
          items: [
            { text: '先のユースケース', link: '/requirements/use-cases/alpha' },
            { text: '後ろのユースケース', link: '/requirements/use-cases/zeta' },
          ],
        },
      ],
    });
    expect(run()[2].items?.map((item) => item.text)).toEqual([
      'デプロイ先',
      '画面',
      'ライブラリ',
      'CI',
    ]);
  });

  it('固定でない名前の段は、名前をそのまま使う', () => {
    const lib = run()[2].items?.find((item) => item.text === 'ライブラリ');
    expect(lib?.items).toEqual([
      {
        text: 'common',
        collapsed: false,
        items: [{ text: 'ログ', link: '/specs/lib/common/logging' }],
      },
    ]);
  });

  it('雛形は載せない', () => {
    expect(JSON.stringify(run())).not.toContain('雛形');
  });

  it('ホームの README.md が無ければ「はじめに」を置かない', () => {
    rmSync(join(docs, 'README.md'));
    expect(run().map((item) => item.text)).toEqual(['要件', '仕様']);
  });

  it('配置の木が空なら章を置かない', () => {
    rmSync(join(docs, 'requirements'), { recursive: true });
    rmSync(join(docs, 'specs'), { recursive: true });
    expect(run().map((item) => item.text)).toEqual(['はじめに']);
  });

  it('章の表示名が layout.json に無ければ名前をそのまま使う', () => {
    write('layout.json', JSON.stringify({ ...layout, labels: {} }));
    expect(run().map((item) => item.text)).toEqual(['はじめに', 'requirements', 'specs']);
  });

  it('除外したページは載せない', () => {
    expect(() => buildSidebar(docs, ['README.md'])).not.toThrow();
    expect(buildSidebar(docs, ['README.md']).map((item) => item.text)).toEqual(['要件', '仕様']);
  });

  it('docs ディレクトリが無ければ例外にする', () => {
    expect(() => buildSidebar(join(docs, 'missing'), [])).toThrow(
      'docs ディレクトリが見つかりません'
    );
  });

  it('layout.json が無ければ例外にする', () => {
    rmSync(join(docs, 'layout.json'));
    expect(() => run()).toThrow('配置の定義が見つかりません');
  });

  it('どの配置にも当たらない文書は例外にする', () => {
    write('specs/stray/x.md', '# 迷子\n');
    expect(() => run()).toThrow(/載っていないページ[\s\S]*specs\/stray\/x\.md/);
  });
});

describe('実際の docs の章立て', () => {
  const realDocs = join(__dirname, '../../docs');

  it('漏れも重複もなく生成できる', () => {
    const sidebar = buildSidebar(realDocs, SIDEBAR_EXCLUDED);
    expect(sidebar.map((item) => item.text)).toEqual(['はじめに', '要件', '仕様']);
  });
});
