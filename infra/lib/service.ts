/**
 * サービスごとに違う値
 *
 * ロールのスタックの名前、ロールの名前と信頼の条件は、ここから組み立てる。
 * ほかのスタックは、今のスタックと同じ名前を保つため、名前を各ファイルに直に持つ。
 * `.github/workflows/deploy.yml` の `STACK_PREFIX` は、`stackPrefix` と同じ値にそろえる
 */
export const service = {
  /** サービス名。タグ `Service` の値 `{serviceName}-github-actions` などに入る */
  serviceName: 'quick-clip',
  /** スタック名の接頭辞。`{stackPrefix}GitHubActions{Dev|Prod}` などになる */
  stackPrefix: 'NagiyuQuickClip',
  /** GitHub のリポジトリ。ロールの名前は、リポジトリ名から `{リポジトリ名}-github-actions-{env}` になる */
  repository: 'nagiyu/quick-clip',
  // GitHub が出す OIDC トークンの sub に、オーナーとリポジトリの ID が入るため
  /** GitHub のオーナー (nagiyu) の ID */
  ownerId: 153594832,
  /** GitHub のリポジトリの ID。`gh api repos/{owner}/{repo} --jq .id` で分かる */
  repositoryId: 1482079320,
} as const;
