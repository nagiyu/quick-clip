---
sources:
  - infra/bin/app.ts
  - infra/lib/cloudfront-stack.ts
  - infra/lib/github-actions-stack.ts
  - .github/workflows/deploy.yml
sources_hash: 5b508bff0113ad1abaca385d79af32241bc610dff689e9b9f895a666b5ce547b
---

# QuickClip のデプロイ先

QuickClip の Web は Lambda (コンテナイメージ) の Function URL を CloudFront の背後に置いて公開する。動画の切り出しなど重い処理は AWS Batch と、専用の Lambda が受け持つ。dev と prod の両方にデプロイする。

## ホスト名

| 環境 | ホスト名 |
|---|---|
| dev | `quick-clip.dev.nagiyu.com` |
| prod | `quick-clip.nagiyu.com` |

ホスト名は共通の組み立て関数 (`getCloudFrontDomainName('quick-clip', environment)`) で決まり、`infra/lib/cloudfront-stack.ts` が CloudFront に渡す。

DNS レコードは、dev は CloudFront の基底スタックが、prod は shared の CNAME が作る。詳しくは nagiyu-platform の [DNS レコードの作り方](https://github.com/nagiyu/nagiyu-platform/blob/develop/docs/platform/specs/deploy.md#dns-レコードの作り方) を参照。

## スタック

`infra/bin/app.ts` が、次の順に作る。環境は CDK の context `env` (既定は `dev`) で決まり、`{Env}` は `Dev` / `Prod` である。dev と prod は別の AWS アカウントにある。CloudFront 以外は `us-east-1` を既定のリージョンにする。CloudFront は `us-east-1` に固定し、Lambda の Function URL をリージョンをまたいで参照する。

| 順 | スタック | 役割 | 含むリソース |
|---|---|---|---|
| 1 | `NagiyuQuickClipSecrets{Env}` | シークレット | Secrets Manager のシークレット ([シークレット](./resource/secrets.md)) |
| 2 | `NagiyuQuickClipStorage{Env}` | ファイルの保存先 | S3 バケット |
| 3 | `NagiyuQuickClipDynamoDB{Env}` | ジョブの保存先 | DynamoDB テーブル |
| 4 | `NagiyuQuickClipECR{Env}` | イメージの置き場 | ECR リポジトリ (web・batch・2 つの Lambda の 4 つ) |
| 5 | `NagiyuQuickClipBatch{Env}` | 動画処理の実行 | AWS Batch |
| 6 | `NagiyuQuickClipMonitoring{Env}` | Batch の失敗の通知 | EventBridge ルール |
| 7 | `NagiyuQuickClipLambda{Env}` | アプリの実行 | Lambda (Function URL つき) |
| 8 | `NagiyuQuickClipCloudFront{Env}` | 公開の入口と DNS | CloudFront |
| 9 | `NagiyuQuickClipGitHubActions{Env}` | このリポジトリの GitHub Actions が AWS に入るためのロール | IAM ロール (dev のアカウントは `quick-clip-github-actions-dev` と `-pr`、prod のアカウントは `-prod`) |

### GitHub Actions のロール

ロールは、同じ名前の GitHub Environment (`dev` / `prod`) のジョブか、PR のジョブ (`-pr`) だけが引き受けられる。権限は、デプロイが実際に使う操作を、このサービスの資材に絞っている。どのロールにも同じ権限が付く。

| 権限 | 使うところ |
|---|---|
| CDK の bootstrap のロール (`cdk-hnb659fds-*`) の引き受け | `cdk diff` と `cdk deploy` |
| `nagiyu-quick-clip-ecr-{env}` (web)・`-batch-ecr-{env}`・`-lambda-clip-ecr-{env}`・`-lambda-zip-ecr-{env}` への push (push の最後に確かめるマニフェストの読み取りを含む) と、ECR のログイン | イメージの push |
| `nagiyu-auth-nextauth-secret-{env}` と `nagiyu-quick-clip-openai-api-key-{env}` の `secretsmanager:GetSecretValue` | `cdk diff` と `cdk deploy` に渡す context |
| `NagiyuQuickClip*` のスタックの `cloudformation:DescribeStacks` | スタックの出力の読み取り |
| public ECR のログイン | イメージのビルド (ベースイメージの pull) |

自分の資材の外に及ぶのは、auth の NextAuth のシークレットの読み取りだけである。Batch が乗る共有 VPC は、CloudFormation がデプロイのときに SSM のパラメータから読むので、ロールの権限は要らない。

ロールができるまで CI は AWS に入れないため、スタックを最初に作るときは、合成したテンプレートを人が CloudFormation の画面から上げる。

## デプロイの流れ

`.github/workflows/deploy.yml` が行う。

| 項目 | 内容 |
|---|---|
| トリガー | develop・`integration/**`・master への push (文書・テスト・検査のワークフローなど、デプロイする資材に関わらないものだけの変更では走らない)。手動実行 (環境と、差分を見るだけ (`diff`) かデプロイまで行う (`deploy`) かを選ぶ) |
| デプロイ先の環境 | 手動実行は選んだ環境。master への push は prod、それ以外の push は dev |
| AWS の認証 | デプロイ先の環境と同じ名前の GitHub Environment の変数 `AWS_ROLE_ARN` のロール |
| 並行実行 | 環境ごとに直列化する。実行中の run は止めず、待機中は最新だけ残す |
| イメージのタグ | コミットの SHA。4 つのイメージで同じ |
| 版 | web・batch・2 つの Lambda の、それぞれの `package.json` の `version`。イメージのビルドの `APP_VERSION` に渡す。CDK に渡す `APP_VERSION` は web の版 |

```mermaid
flowchart TD
    A[diff<br/>全スタックの差分] --> B[infrastructure-base<br/>ロール・Secrets・Storage・DynamoDB・ECR]
    B --> C[build<br/>web・batch・lambda-clip・lambda-zip のイメージ]
    C --> D[infrastructure-app<br/>全スタック]
    D --> E[verify<br/>ヘルスチェック]
```

| ジョブ | 内容 |
|---|---|
| `diff` | シークレットを取り出し、全スタックの `cdk diff` をログに残す。手動実行で `diff` を選んだときは、ここで終わる |
| `infrastructure-base` | ロール・Secrets・Storage・DynamoDB・ECR のスタックをデプロイする。ロールに足した権限が、同じ実行の後続のジョブから効くよう、ロールのスタックを先に置く |
| `build` | ECR のスタックの出力からリポジトリを取り出し、4 つのイメージを並行してビルドして push する |
| `infrastructure-app` | シークレットを取り出し、全スタックをデプロイする (`--all`) |
| `verify` | CloudFront のスタックの出力からディストリビューションのドメイン名を取り出し、そのドメインの `/api/health` が 200 を返すまで確かめる |

シークレットは、NextAuth のシークレットを `--context nextAuthSecret` に、OpenAI の API キーを `--context openAiApiKey` に渡す。渡さないと仮の値 `PLACEHOLDER` で合成される。web のイメージには、GitHub Environment の変数 `VAST_TAG_URL` を、ビルド引数 `NEXT_PUBLIC_VAST_TAG_URL` で渡す ([Web の実行環境](./resource/web-runtime.md))。

CloudFront のキャッシュ削除は行わない。

## 理由

Batch の ARN は命名規則から組み立てて Lambda と Monitoring に渡す。スタック間の Export / Import を作らないのは、ジョブ定義のリビジョンが変わったときに Export の値が変わり、CloudFormation が更新を拒否するためである。
