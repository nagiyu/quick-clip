# quick-clip

さくっとクリップ (QuickClip) は、長い動画から見どころの候補を自動で抽出し、確かめて選んだ区間を分割クリップとして書き出すサービス。目的と要件は [`docs/`](./docs/) にある。

運用ルール・skill・agent・docs の正本は [nagiyu-platform](https://github.com/nagiyu/nagiyu-platform) にある。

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

- 版は、web・batch・lambda/clip・lambda/zip の `package.json` の `version` で、それぞれ持つ。`release/vX.Y.Z` の `X.Y.Z` は web の版にそろえる。デプロイで `APP_VERSION` として渡り、`/api/health` に出る版である
- develop と `integration/**` に入ると dev へ、master に入ると prod へ、`.github/workflows/deploy.yml` がデプロイする

## ライセンス

MIT と Apache-2.0 のどちらかを選んで使える (`MIT OR Apache-2.0`)。

- [MIT License](./MIT_LICENSE)
- [Apache License 2.0](./Apache_LICENSE)
