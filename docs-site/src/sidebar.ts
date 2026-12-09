import { existsSync } from 'node:fs';
import { ERROR_MESSAGES } from './constants';
import { buildLayoutTree, loadLayout, templateExclusion } from './layout-tree';
import {
  INDEX_FILE,
  claim,
  isExcluded,
  listMarkdown,
  toLink,
  type BuildContext,
  type SidebarItem,
} from './sidebar-utils';

const HOME_TITLE = 'はじめに';

/**
 * docs の中身からサイドバーを作る。手で一覧を保守しないための生成。
 * layout.json の patterns に当たる文書を、docs 直下の章ごとの木にし、ホームの README.md を先頭に「はじめに」として置く。
 * 配置に当たらない .md を黙って落とすと読み手から消えるため、載らないページ・
 * 2 か所に載るページがあれば例外で止める。
 *
 * @param docsDir docs ディレクトリの絶対パス
 * @param excluded サイトに載せない docs 直下からの相対パス (`dir/**`)。layout.json の雛形は自動で除く
 */
export function buildSidebar(docsDir: string, excluded: readonly string[]): SidebarItem[] {
  if (!existsSync(docsDir)) throw new Error(ERROR_MESSAGES.DOCS_DIR_NOT_FOUND(docsDir));
  const layout = loadLayout(docsDir);
  const allExcluded = [...excluded, templateExclusion(layout)];
  const ctx: BuildContext = {
    docsDir,
    excluded: allExcluded,
    claimed: new Set(),
    duplicates: new Set(),
  };

  const files = listMarkdown(docsDir).filter((path) => !isExcluded(path, allExcluded));
  const tree = buildLayoutTree(docsDir, layout, files);
  tree.paths.forEach((path) => claim(ctx, path));

  // ホームは木の中ではなく、先頭に固定の名前で置く
  const homeLink = toLink(INDEX_FILE);
  const sidebar: SidebarItem[] = tree.items.filter((item) => item.link !== homeLink);
  if (files.includes(INDEX_FILE)) sidebar.unshift({ text: HOME_TITLE, link: homeLink });

  if (ctx.duplicates.size > 0) {
    throw new Error(ERROR_MESSAGES.DUPLICATE_PAGES([...ctx.duplicates].sort()));
  }
  const unlisted = files.filter((path) => !ctx.claimed.has(path));
  if (unlisted.length > 0) throw new Error(ERROR_MESSAGES.UNLISTED_PAGES(unlisted));
  return sidebar;
}

/**
 * 本文の `{{` を Vue の補間として解釈させないための文字参照に置き換える。
 * docs は GitHub 上の Markdown として書かれており、`{{ }}` は補間ではなく文字として読まれる。
 */
export function escapeInterpolation(html: string): string {
  return html.replace(/\{\{/g, '&#123;&#123;').replace(/\}\}/g, '&#125;&#125;');
}
