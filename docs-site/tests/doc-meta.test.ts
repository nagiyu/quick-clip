import { REPOSITORY_BLOB_URL } from '../src/constants';
import { parseSources, sourceLink } from '../src/doc-meta';

describe('doc-meta', () => {
  it('sources は GitHub のファイルへのリンクになる', () => {
    expect(sourceLink('web/src/a.ts')).toEqual({
      label: 'web/src/a.ts',
      href: `${REPOSITORY_BLOB_URL}web/src/a.ts`,
      external: true,
    });
  });

  it('frontmatter の sources をリンクにし、文字列以外は読み飛ばす', () => {
    const links = parseSources({ sources: ['a.ts', 1, 'b.ts'] });
    expect(links.map((link) => link.label)).toEqual(['a.ts', 'b.ts']);
  });

  it('sources が無い・配列でなければ空', () => {
    expect(parseSources({})).toEqual([]);
    expect(parseSources({ sources: 'a.ts' })).toEqual([]);
  });
});
