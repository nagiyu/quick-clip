---
name: exploratory-test
description: Quick Clip の探索的テストの、サービスに固有の部分。探索的テストの Issue を進めるとき、Quick Clip をローカルで起動してブラウザで探索するとき、探索担当のサブエージェントに Quick Clip の起動の手順と勘所を渡すときに使う。探索担当に渡すパス、起動の手順と勘所、偽の AWS (DynamoDB / S3 / Batch / Lambda) のスクリプトを持つ。
---

# 探索的テスト (Quick Clip)

進め方の指針 (準備、探索担当の回し方、後片付け、起票の進め方、探索担当への共通の指示) は、nagiyu-platform の [`exploratory-test`](https://github.com/nagiyu/nagiyu-platform/blob/develop/.claude/skills/exploratory-test/SKILL.md) スキルにある。nagiyu-platform を `add_repo` で足し (読み取りだけでよい)、develop ブランチのそのスキルを読んで進める。このスキルは、指針の言う「サービスのスキル」にあたる。

記号の意味は次のとおり。

- `<ROOT>`: リポジトリルート
- `<W>`: web に割り当てたポート
- `<F>`: 偽の AWS に割り当てたポート
- `<SCRIPTS>`: このスキルの `scripts` の絶対パス (`<ROOT>/.claude/skills/exploratory-test/scripts`)

## 探索担当に渡すパス

| 記号 | 値 |
|---|---|
| `<web ディレクトリ>` | `<ROOT>/web` |
| `<docs ディレクトリ>` | `<ROOT>/docs` |
| `<CI ワークフロー>` | `<ROOT>/.github/workflows/check.yml` |

## 起動の手順

起動の形は、指針の共通の指示の「起動手順」の手順 3 を基本にし、ここでは「事前のビルド」と「渡す環境変数」だけを書く。

事前のビルド: `npm run build --workspace=@nagiyu/quick-clip-core`

インメモリ DB の仕組みが無いので、偽の AWS に向ける。

1. 偽の AWS を起動する。DynamoDB / S3 (マルチパートを含む) / Batch / Lambda を 1 ポートで動かす。グループ ID は、`pgrep` で探さず、起動するシェルに自分で書き出させる。スクリプトのパスはどの担当でも同じなので、`pgrep` で探すと、先に起動したほかの担当のものを拾い、後片付けでそちらを止めてしまう。

    ```bash
    FAKE_PORT=<F> setsid bash -c 'echo $$ > <作業ディレクトリ>/fake.pgid; exec node <SCRIPTS>/fake-aws/quick-clip-fake-aws.js' > <作業ディレクトリ>/fake.log 2>&1 < /dev/null &
    ```

2. `.env.test` が無いので、`DOTENV_CONFIG_PATH` と `NODE_OPTIONS` の指定は外し、環境変数を直接渡す。web は次の環境変数を渡して起動する。ETag を CORS で expose する必要があるが、偽のサーバーは既定で expose する。

    ```
    AWS_ENDPOINT_URL_DYNAMODB / _S3 / _BATCH / _LAMBDA=http://127.0.0.1:<F>
    AWS_ACCESS_KEY_ID=fakekey
    AWS_SECRET_ACCESS_KEY=fakesecret
    AWS_REGION=us-east-1
    DYNAMODB_TABLE_NAME / S3_BUCKET=qc-bucket / BATCH_JOB_QUEUE_ARN / BATCH_JOB_DEFINITION_PREFIX
    CLIP_REGENERATE_FUNCTION_NAME / ZIP_GENERATOR_FUNCTION_NAME=ダミー (それぞれ名前に clip / zip を含める。偽のサーバーは関数名の部分一致で、作り直しと ZIP を見分ける)
    AUTH_SECRET=ダミー
    NEXT_PUBLIC_AUTH_URL=ダミーの URL (空だと「ログインする」「プランを見る」が相対パスになり、404 になる)
    ```

偽の AWS は、`localhost` ではなく `127.0.0.1` で向ける (S3 が path-style になる)。

## 勘所

- ブラウザでは web を `http://localhost:<W>` で開く。`next dev` は `allowedDevOrigins` に無いオリジンからの `/_next/*` を拒むので、`127.0.0.1:<W>` で開くと JS が動かず、ファイルを選んでも何も起きない (サーバーログに `Blocked cross-origin request to Next.js dev resource` が出る)。curl で API を叩くのは `127.0.0.1` でもよい。
- `transcript.json` の本文は `[{start,end,text}]` の配列そのもの。`{segments:[...]}` の形で置くと、見どころ確認画面が落ちる。
- `seedJob` のジョブは `durationSec` を持たないので、時刻の上限の判定は試せない。試すなら、`curl -X POST http://127.0.0.1:<W>/api/jobs -H 'Content-Type: application/json' -d '{"fileName":"a.mp4","fileSize":1000,"durationSec":120}'` で作ったジョブを、`setBatch {jobId,status:"SUCCEEDED"}` と `seedHighlight` で仕上げる。画面からアップロードしなくて済む。
- マルチパートを試す大きなファイルは、`truncate -s 120M <作業ディレクトリ>/big.mp4` の疎なファイルで足りる (3 パートになる)。

- seed (`POST /__admin/...`): `seedJob {jobId,batchStatus,batchStage,analysisProgress,errorMessage}`、`seedHighlight {jobId,highlightId,order,startSec,endSec,status,clipStatus,dominantEmotion}`。引数は camelCase で、偽のサーバーが実データと同じ PascalCase (`BatchJobID` / `ClipStatus` など) に直して保存する。API が作ったジョブにも `setBatch` が効く。
- `dominantEmotion` は `laugh` / `excite` / `touch` / `tension` のどれか。範囲外の値が 1 件でもあると、見どころの一覧 API 全体が 500 になる。
- 文字起こしは `putObject {key,body}`。状態の遷移は `setBatch`、障害注入は `behavior {ddbFail,lambdaFail,s3PutFail,noEtagExpose,clipDelayMs,zipDelayMs}`。
- ジョブの状態は DynamoDB の `BatchJobID` と Batch の DescribeJobs で決まる。ポーリング間隔は、処理中画面が 5 秒、見どころが 3 秒、ZIP が 3 秒。
- `tests/fixtures/sample.mp4` は 14 バイトのダミー。長さを読めないので、動画の長さの判定を素通りする。マルチパートを試すなら、100MB 以上のファイルを作業ディレクトリに作り、使い終わったら消す。
- 広告は `NEXT_PUBLIC_VAST_TAG_URL` を付けて再起動する (コンパイル時に埋め込まれる)。`page.route('https://imasdk.googleapis.com/**')` で abort や hang を制御する。同じ `page.route` で偽の `window.google.ima` を返すスクリプトを fulfill すると、`AdsManager.init` の引数や広告の完了のイベントを操れる。
- 見どころ画面は PC のみの仕様。採否のラジオは楽観更新ではないので、`check()` ではなく `click()`。
- `AUTH_SECRET` にダミーの値を渡す。無いと `/api/auth/session` が毎回 500 になり、コンソールがエラーで埋まる (匿名での利用は動く)。
- `putObject` の `key` は、先頭にバケット名を付ける (`qc-bucket/outputs/<jobId>/transcript.json`)。付けないと NoSuchKey になり、文字起こしは空で返る。
- 偽のサーバーは UpdateItem の `ADD` に対応していない。利用回数が増えないので、利用上限の画面は `page.route` で `/api/usage` と `/api/jobs` をモックして見る。
- `s3PutFail` は単一の PUT にだけ効き、マルチパートの UploadPart には効かない。
- 偽の S3 は、GET の `response-content-disposition` を無視して `Content-Disposition` を返さない。ブラウザで落とした ZIP の保存名は `clips.zip` になるので、保存名は `GET /api/jobs/<jobId>/download` の `downloadUrl` のクエリで見る。
- ZIP を準備している間のボタンは、アクセシブルネームが空になり、`getByRole('button', { name: /ZIP/ })` に当たらない。`button[aria-busy]` で取る。
- `seedJob` の `analysisProgress` は、オブジェクトで渡すか省く。文字列 (`"50"`) を渡すと、そのジョブの API がすべて壊れる (取得は 404、ほかは 500)。
- 画面には、Next のルートのアナウンサーとして、空の `[role=alert]` がいつもある。エラーの文は `.MuiAlert-message` で取る。
- 動画の長さの判定は、`ffmpeg -f lavfi -i color=c=black:s=64x36:r=1 -t 3700 -c:v libx264 -preset ultrafast <作業ディレクトリ>/long.mp4` で作る、約 50KB の 62 分の動画で試せる。headless の chromium でも長さを読める。
- 見どころの更新の 409 (作り直しの最中) は、`behavior {clipDelayMs:60000}` にして時刻を直し、作り直しが終わる前に、別のタブか curl で同じ見どころを更新すると出る (作り直しの最中は、画面の時刻の入力が止まるため)。

### 勘所の足し方

探索担当が返す「このサービスを探索するときの勘所」のうち、次回の手戻りを減らすものを、この節に足す。コードや既存の E2E を読めば分かることは足さない。足すときは、探索的テストの Issue の対応として、このファイルを変える Draft の PR を出す。

## 同梱物

| パス | 内容 |
|---|---|
| `scripts/fake-aws/quick-clip-fake-aws.js` | Quick Clip 用の偽の AWS (DynamoDB / S3 / Batch / Lambda)。起動方法、対応する API、管理用エンドポイントは先頭に書いてある |
