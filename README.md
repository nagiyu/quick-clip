<!-- nagiyu-service-template から作ったサービスのリポジトリの README の雛形。サービス名と説明を書き換えて使う -->

# サービス名

<!-- このサービスが何かを 1〜2 文で書く。目的と要件は docs/ にある -->

運用ルール・skill・agent・docs の正本は [nagiyu-platform](https://github.com/nagiyu/nagiyu-platform) にある。

## 作った直後にやること

<!-- やり終えたら、この節は消す -->

### テンプレートから作るとき

- 「Include all branches」はオフのままにする。オンにすると、ブランチどうしの履歴がつながらず、`develop` から `master` への PR を作れなくなる
- 作ったら、`develop` から `master` を切る

### GitHub の設定

- Settings → General
  - Default branch を `develop` にする
  - Pull Requests → Automatically delete head branches を ON にする
- Settings → Rules → Rulesets で、ブランチの保護を設定する

### サービスごとに違う値を書き換える

テンプレートが持つものの中で、書き換えるのは次の 3 か所だけで、ほかはここから組み立てる。テンプレートに書いてある値は、nagiyu-service-template 自身のもの。

| 場所 | 値 |
|---|---|
| `infra/lib/service.ts` | サービス名、スタック名の接頭辞、リポジトリ、リポジトリの ID (`gh api repos/{owner}/{repo} --jq .id`) |
| `.github/workflows/deploy.yml` の `env.STACK_PREFIX` | `infra/lib/service.ts` の `stackPrefix` と同じ値 |
| `infra/package.json` と `infra/package-lock.json` の `name` | `@nagiyu/infra-<サービス名>` |

### アプリを置く

アプリの置き方 (ルートに 1 つ置くか、npm workspaces で core・web・batch などを並べるか) と、アプリのスタックは、テンプレートに無い。形は、先に外へ出した同じ形のサービス (アプリ 1 つなら nagiyu-tools、core・web・batch なら nagiyu-niconico-mylist-assistant) にそろえ、次を足す。

- アプリと、その `Dockerfile`
- `infra/` に、アプリのスタック (ECR・Lambda・CloudFront など)。`infra/bin/app.ts` に並べる
- `infra/lib/github-actions-stack.ts` のロールに、デプロイが使う権限 (イメージの push など)
- `check.yml` に、アプリの検査 (lint・整形・テスト・ビルド・Docker のビルド・E2E)
- `deploy.yml` に、ロールのデプロイの後の段取り (イメージのビルドと push、アプリのスタックのデプロイ、デプロイ後の確認)
- 版をどの `package.json` で持つかを決め、「ブランチとリリース」に書く

### AWS と Environment

ロールができるまで CI は AWS に入れないので、ロールのスタックは、最初の 1 回だけ人が画面から作る。

1. `infra/` で、ロールのスタックのテンプレートを合成する: `npx cdk synth --context env=dev <接頭辞>GitHubActionsDev`
2. dev のアカウントの us-east-1 で、CloudFormation の画面からスタックを作る
    - スタック名は、合成したスタックの名前にそろえる
    - パラメータ `BootstrapVersion` は既定のまま
    - 「機能」で、IAM のカスタム名の承認 (`CAPABILITY_NAMED_IAM`) にチェックを入れる
    - ロール `<リポジトリ名>-github-actions-dev` と `-pr` ができる (サービス名ではなく、リポジトリ名から作られる)
3. Settings → Environments に `dev` を作り、変数 `AWS_ROLE_ARN` に dev のロールの ARN を置く
4. Settings → Secrets and variables → Actions → Variables (リポジトリの変数) に、`AWS_PR_ROLE_ARN` として pr のロールの ARN を置く。PR の Docker のビルドが、public ECR へのログインに使う。PR のジョブは Environment を使わないので、Environment ではなくリポジトリの変数にする
5. prod も、prod のアカウントで 1〜3 を同じように行う (`env=prod`、Environment `prod`)。pr のロールは dev のアカウントにだけできる
6. Actions から `deploy` を手で起動し、`mode: diff` で、変数とロールが正しいことを確かめる

### ファイル

- この README の、サービス名と説明を書き換える
- `CLAUDE.md` の「このリポジトリ固有のこと」の、テンプレートについての行を書き換える
- `docs/requirements/purpose.md` を書く。ほかの文書の雛形は、nagiyu-platform の `docs/services/_template/` にある
- `CODEOWNERS` を見直す

## 構成

| 場所 | 中身 |
|---|---|
| `infra/` | AWS CDK のアプリ。ルートとは別の npm プロジェクト。GitHub Actions 用のロールのスタックを持つ |
| `docs/` | 要件と仕様。置き方は、nagiyu-platform の `docs/services/<service>/` と同じ |

## 開発

`infra/` は `infra/` の中で `npm ci` してから、各 script を使う。

```sh
cd infra
npm ci
npm run lint
npm run format:check
npm run build
npm run synth -- --context env=dev --quiet
```

PR では `.github/workflows/check.yml` が検査を流す。

## ブランチとリリース

進め方は nagiyu-platform の [ブランチの規約](https://github.com/nagiyu/nagiyu-platform/blob/develop/docs/platform/rules/branching.md) のとおり。このリポジトリで違う点だけを書く。

<!-- 版を持つ package.json を書く -->
- 版は、`package.json` の `version` で持つ。`release/vX.Y.Z` の `X.Y.Z` はこの版にそろえる
- develop と `integration/**` に入ると dev へ、master に入ると prod へ、`.github/workflows/deploy.yml` がデプロイする
- テンプレートの nagiyu-service-template 自体は、版を持たず、`develop` だけを持つ。上の 2 つと「作ったら、`develop` から `master` を切る」は、テンプレートから作ったリポジトリでのこと

## ライセンス

MIT と Apache-2.0 のどちらかを選んで使える (`MIT OR Apache-2.0`)。

- [MIT License](./MIT_LICENSE)
- [Apache License 2.0](./Apache_LICENSE)
