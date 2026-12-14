---
sources:
  - infra/lib/secrets-stack.ts
  - infra/lib/batch-stack.ts
  - infra/lib/github-actions-stack.ts
  - infra/bin/app.ts
  - .github/workflows/deploy.yml
  - batch/src/lib/environment.ts
sources_hash: 72f67d675074a6eb2b35bae7b7bb9164a848dc09ff6dd2ba4b6ba54235c2129c
---

# シークレット

OpenAI の API キーを持つ Secrets Manager のシークレット。Batch のジョブ定義がこのシークレットを参照し、ジョブのコンテナの起動のときに、値が環境変数に入る。

## リソース

| 名前 | 種類 | 用途 |
|---|---|---|
| `nagiyu-quick-clip-openai-api-key-{env}` | Secrets Manager のシークレット | OpenAI の API キー (文字起こしと感情分析に使う) |

`{env}` は `dev` か `prod`。スタックは `NagiyuQuickClipSecrets{Env}` ([デプロイ先](../deploy.md))。タグは `Application` が `nagiyu`、`Service` が `quick-clip`、`Environment` が環境名。

## 設定値

| 項目 | 値 |
|---|---|
| 値 | JSON `{"apiKey": "..."}` |
| 作られ方 | 仮の値 `PLACEHOLDER` で作られ、実際のキーで上書きする (下の「手順」) |
| 削除ポリシー | 指定しない (CloudFormation の既定) |

- コードは `PLACEHOLDER` を特別に扱わない。仮の値のまま、そのまま API キーとして Batch に渡る
- キーが空か空白だけのときは、キーがないものとして扱う ([バッチの実行環境](./batch-runtime.md)の環境変数 `OPENAI_API_KEY`)

## 環境変数

Batch の 3 つのジョブ定義が、ジョブ定義の `secrets` でシークレットを参照する ([バッチの実行環境](./batch-runtime.md))。値は、ジョブのコンテナの起動のときに、タスク実行ロールが Secrets Manager から読んで入れる。デプロイのワークフローと CDK は値を読まない。

| シークレットの値 | 参照の形 | 環境変数 |
|---|---|---|
| `apiKey` | `arn:aws:secretsmanager:{region}:{account}:secret:nagiyu-quick-clip-openai-api-key-{env}:apiKey::` | `OPENAI_API_KEY` |

- 値を変えたら、そのあとに起動するジョブから新しい値になる。再デプロイは要らない。起動済みのジョブは、古い値のまま動く
- コンテナの中のコードは Secrets Manager を読まない。読むのは、コンテナを起動するタスク実行ロールだけ

## 権限

このシークレットを読むのは、Batch のタスク実行ロールだけ ([バッチの実行環境](./batch-runtime.md))。Batch のジョブロールと Web の実行のロールは、読む権限を持たない ([Web の実行環境](./web-runtime.md))。デプロイのワークフローが引き受ける GitHub Actions のロールも、読む権限を持たない ([デプロイ先](../deploy.md)の「GitHub Actions のロール」)。

## AUTH_SECRET

ログインの JWT を検証する `AUTH_SECRET` は、Auth が作るシークレットを読むだけで、Quick Clip では作らない。値と作られ方は [Auth のシークレット](https://github.com/nagiyu/nagiyu-platform/blob/develop/docs/services/auth/specs/resource/secrets.md)にある。デプロイのワークフローが `nagiyu-auth-nextauth-secret-{env}` を読み、CDK の context `nextAuthSecret` で Web に渡す ([Web の実行環境](./web-runtime.md))。

## 理由

- 値をデプロイで読んでジョブ定義の環境変数に入れると、値が CloudFormation のテンプレートとジョブ定義に平文で残る。そうなると、Secrets Manager の権限が無くても、テンプレートやジョブ定義を読める人が値を読める。ジョブ定義からシークレットを参照すれば、値はどちらにも残らない
- シークレットのスタックを ECR のスタックと同じジョブで先にデプロイするのは、Batch のジョブ定義が参照するシークレットを、先に作っておくため

## 手順

AWS CLI は、環境ごとに `--profile nagiyu-dev` か `--profile nagiyu-prod` を付ける。

### OpenAI の API キーを設定する

初回のデプロイでは、シークレットが仮の値で作られる。実際のキーで上書きする。

1. OpenAI の管理画面で、API キーを発行する
2. シークレットの値を上書きする

    ```bash
    aws secretsmanager put-secret-value \
        --secret-id nagiyu-quick-clip-openai-api-key-{env} \
        --secret-string '{"apiKey":"<OpenAI の API キー>"}' \
        --region us-east-1 --profile nagiyu-{env}
    ```

3. 確かめる。dev で、AI 解析ありの動画を流し、進捗の文字起こしが終わることを見る。OpenAI の実際のキーが要るので、CI には置かない。再デプロイは要らない。値は、ジョブのコンテナの起動のときに読まれる

### シークレットを入れ替える

入れ替えの周期は決めない。漏れたとき、または理由があるときに行う。OpenAI の管理画面で新しいキーを発行し、「OpenAI の API キーを設定する」の手順で上書きする。上書きのあとに起動するジョブから、新しいキーになる。古いキーは、実行中のジョブが終わってから、OpenAI の管理画面で無効にする。
