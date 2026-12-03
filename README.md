# quick-clip

さくっとクリップ (QuickClip) は、長い動画から見どころの候補を自動で抽出し、確かめて選んだ区間を分割クリップとして書き出すサービス。目的と要件は [`docs/`](./docs/) にある。

運用ルール・skill・agent・docs の正本は [nagiyu-platform](https://github.com/nagiyu/nagiyu-platform) にある。

## 作った直後にやること

<!-- やり終えたら、この節は消す -->

### デプロイの段取りを足す

アプリと、アプリのスタックは置いた。デプロイに要る次のものが、まだ無い。

- `infra/lib/github-actions-stack.ts` のロールに、デプロイが使う権限 (イメージの push など)
- `deploy.yml` に、ロールのデプロイの後の段取り (イメージのビルドと push、アプリのスタックのデプロイ、デプロイ後の確認)
- 版をどの `package.json` で持つかを決め、「ブランチとリリース」に書く。今は、web・batch・lambda などの `package.json` がそれぞれ版を持つ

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

## 構成

| 場所 | 中身 |
|---|---|
| `core/` | web・batch・クリップの Lambda が共有するロジック (`@nagiyu/quick-clip-core`)。publish しない |
| `web/` | Next.js のアプリ (`@nagiyu/quick-clip-web`)。Lambda で動かす |
| `batch/` | 見どころを抽出するバッチ (`@nagiyu/quick-clip-batch`)。AWS Batch で動かす |
| `lambda/clip/` | クリップを切り出し直す Lambda (`@nagiyu/quick-clip-lambda-clip`) |
| `lambda/zip/` | 採用したクリップを ZIP にまとめる Lambda (`@nagiyu/quick-clip-lambda-zip`) |
| `infra/` | AWS CDK のアプリ。ルートとは別の npm プロジェクト |
| `docs/` | 要件と仕様 |

core・web・batch・lambda は、ルートの `package.json` の npm workspaces で並べている。

## 開発

```sh
npm ci
npm run build --workspace=@nagiyu/quick-clip-core  # web・batch・lambda/clip は、ビルドした core を使う
npm run lint
npm run format:check
npm run test:coverage --workspace=@nagiyu/quick-clip-web  # カバレッジが 80% を下回ると失敗する
npm run test:e2e --workspace=@nagiyu/quick-clip-web
```

`infra/` は `infra/` の中で `npm ci` してから、各 script を使う。

PR では `.github/workflows/check.yml` が検査を流す。

## ブランチとリリース

進め方は nagiyu-platform の [ブランチの規約](https://github.com/nagiyu/nagiyu-platform/blob/develop/docs/platform/rules/branching.md) のとおり。このリポジトリで違う点だけを書く。

<!-- 版を持つ package.json を書く -->
- 版は、`package.json` の `version` で持つ。`release/vX.Y.Z` の `X.Y.Z` はこの版にそろえる
- develop と `integration/**` に入ると dev へ、master に入ると prod へ、`.github/workflows/deploy.yml` がデプロイする

## ライセンス

MIT と Apache-2.0 のどちらかを選んで使える (`MIT OR Apache-2.0`)。

- [MIT License](./MIT_LICENSE)
- [Apache License 2.0](./Apache_LICENSE)
