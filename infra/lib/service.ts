/**
 * サービスごとに違う値。テンプレートから作った直後に、ここを書き換える
 *
 * 書いてある値は、テンプレートのリポジトリ (nagiyu-service-template) 自身のもの。
 * 書き換え忘れても、ロールの信頼がテンプレートのリポジトリを指すので、デプロイは入れずに落ちる。
 *
 * ロールのスタックの名前、ロールの名前と信頼の条件は、ここから組み立てる。
 * `.github/workflows/deploy.yml` の `STACK_PREFIX` は、`stackPrefix` と同じ値にそろえる
 */
export const service = {
  /** サービス名。タグ `Service` の値 `{serviceName}-github-actions` などに入る */
  serviceName: 'service-template',
  /** スタック名の接頭辞。`{stackPrefix}GitHubActions{Dev|Prod}` などになる */
  stackPrefix: 'NagiyuServiceTemplate',
  /** GitHub のリポジトリ。ロールの名前は、リポジトリ名から `{リポジトリ名}-github-actions-{env}` になる */
  repository: 'nagiyu/nagiyu-service-template',
  // GitHub が出す OIDC トークンの sub に、オーナーとリポジトリの ID が入るため
  /** GitHub のオーナー (nagiyu) の ID */
  ownerId: 153594832,
  /** GitHub のリポジトリの ID。`gh api repos/{owner}/{repo} --jq .id` で分かる */
  repositoryId: 1477625022,
} as const;
