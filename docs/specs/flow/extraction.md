---
sources:
  - web/src/app/page.tsx
  - web/src/app/jobs/[jobId]/page.tsx
  - web/src/app/jobs/[jobId]/highlights/page.tsx
  - web/src/app/api/jobs/route.ts
  - web/src/app/api/jobs/[jobId]/route.ts
  - web/src/app/api/jobs/[jobId]/complete-upload/route.ts
  - web/src/app/api/jobs/[jobId]/abort-upload/route.ts
  - core/src/libs/quick-clip-batch-runner.ts
  - core/src/libs/job.service.ts
  - infra/lib/storage-stack.ts
  - infra/lib/dynamodb-stack.ts
sources_hash: 508d820ecf92dfbe6c8a082e5d704db18d38a1e5469acae559018f69cf6c6b34
---

# 見どころを受け取るまでの経路

利用者が動画をアップロードしてから、見どころとクリップを受け取れる状態になるまでの流れ。動画の転送は、サーバー (Lambda) を通さず、ブラウザと S3 の間で直接行う。

## 起点

- 利用者が[アップロード画面](../screen/upload.md)で MP4 (20 GiB 以下) を選び、「アップロードして処理開始」を押す
- 結果は、利用者が[処理状況画面](../screen/job-status.md)で見る。完了を利用者に知らせる仕組み (通知) はない。タブを閉じても処理は続き、URL を控えておけば、あとで同じ画面を開ける

## 経路

```mermaid
flowchart TD
    A[① ジョブを作る<br/>利用回数を数える] --> B{② 100 MiB 以上か}
    B -->|いいえ| C[③ Batch へ投入<br/>ブラウザが S3 へ PUT]
    B -->|はい| D[③ ブラウザが S3 へ分割 PUT<br/>完了を通知]
    D --> E[④ Batch へ投入]
    C --> F[⑤ 抽出バッチが処理]
    E --> F
    F --> G[⑥ 画面が 5 秒ごとに状態を確認]
    G --> H[⑦ 見どころ確認画面で受け取る]
```

1. **作成**: 画面が `POST /api/jobs` を呼ぶ。API は検査し、利用回数を数え、ジョブを保存して、アップロード用の署名付き URL を返す ([ジョブ API](../api/jobs.md)、[利用回数の流れ](./usage-metering.md))
2. **アップロード**
    - 100 MiB 未満: ブラウザが URL へ 1 回の `PUT` を行う。Batch への投入は、作成のときに済んでいる。投入された Batch が先に動き出すので、S3 に動画が届くまで、入力を取りに行って待つ ([抽出バッチ](../batch/extract.md))
    - 100 MiB 以上: 50 MiB ずつに分け、すべてを並列で `PUT` する。進捗は完了した数で出す。成功したら `complete-upload` で完了を伝え、API が S3 の分割アップロードを完了して Batch に投入する。`PUT` が 1 つでも失敗したら、残りの `PUT` を取り消し、`abort-upload` で中断する
3. **投入**: ファイルサイズと動画の長さから[ジョブ定義のサイズ](../term/job-definition-size.md)を選び、Batch に 1 件投入する。画面は、動画の送信が終わると `/jobs/{jobId}` に移る。100 MiB 未満は `PUT` の成功のあと、分割は `complete-upload` の成功のあと
4. **処理**: [抽出バッチ](../batch/extract.md)が、取得、解析、切り出し、保存の順に進め、段階と解析の内訳をジョブに書く。見どころは、クリップを S3 に置いたあとに保存するので、見どころが見えるときは、全クリップが `GENERATED` になっている
5. **確認**: 処理状況画面が `GET /api/jobs/{jobId}` を 5 秒ごとに呼ぶ。API は Batch の状態から `PENDING`、`PROCESSING`、`COMPLETED`、`FAILED` を求めて返す ([ジョブとステータス](../term/job.md))。完了後も止めない。`COMPLETED` で広告が終わると (広告がなければすぐ)、「見どころを確認する」が出る
6. **受け取り**: 見どころ確認画面が、ジョブが `COMPLETED` と確かめてから、復旧と一覧と文字起こしの API を呼ぶ ([見どころ API](../api/highlights.md))。見どころとクリップの署名付き URL (有効 3,600 秒) を受け取る

## 届く先

- **見どころ確認画面**: 見どころの一覧、プレビューするクリップ、文字起こし。ここから採否と開始・終了の調整、ZIP のダウンロードへ進む
- **S3 バケット**: クリップ (`outputs/{jobId}/clips/{highlightId}.mp4`) と文字起こし。ブラウザが署名付き URL で直接読む

## 失敗・取りこぼしのとき

- 分割アップロードの `PUT` が失敗したときは、画面が `abort-upload` を呼び、S3 の中断が成功すると、API が数えた利用回数を戻す。画面には、利用者が分割アップロードをやめる操作はない。完了の API が例外になったときも、API が数えた利用回数を戻す ([利用回数の流れ](./usage-metering.md))
- 100 MiB 未満で、アップロードに失敗したときは、投入済みの Batch が 3 秒おきに最大 600 回入力を取りに行き、見つからなければ失敗する (`FAILED`)。利用回数は、Batch が失敗するときに戻る。画面は、アップロードの失敗のメッセージを出して、そのまま残る
- Batch が失敗すると、ジョブは `FAILED` になり、画面は `errorMessage` か「処理に失敗しました」を出す。このとき利用回数は戻り、Admin のエラー履歴にも残る ([抽出バッチ](../batch/extract.md))
- 動画の長さが段の上限を超えていたときは、Batch は成功で終えるが、ジョブは `FAILED` として見せる。申告された長さで通った動画が、実際には長かったときの安全網
- ジョブと見どころは作成の 24 時間後に DynamoDB の TTL で消え、S3 のファイル (動画、クリップ、文字起こし、ZIP) は、ファイルを作ってから 1 日で S3 のライフサイクルで消える ([ストレージ](../resource/storage.md))。ジョブが消えたあとは、画面が「指定されたジョブが見つかりません」を出す。TTL の削除は遅れるため、Web の API は、期限 (`expiresAt`) を過ぎたジョブと見どころを、削除の前でも同じく見つからない扱い (404) にする。期限後は S3 のファイルも消えていて、削除の前後で見え方を変えないためである。Batch は、処理中のジョブの記録と利用回数の戻しを期限で止めないため、期限を見ない
- 見どころ確認画面は、ジョブが処理中か失敗のときは、一覧を取らず、処理状況画面への案内だけを出す

## つながり

```mermaid
flowchart TD
    U[アップロード画面] --> A[ジョブ API]
    A --> D[(ジョブのテーブル)]
    U -->|署名付き URL| S[(S3 バケット)]
    A -->|SubmitJob| B[AWS Batch]
    B --> W[抽出バッチ]
    W --> S
    W --> D
    P[処理状況画面] -->|状態を取得| A
    H[見どころ確認画面] -->|一覧を取得| K[見どころ API]
    K --> D
    H -->|クリップを再生| S
```

## 理由

- 動画の転送は、サーバー (Lambda) を通さず、ブラウザと S3 の間で直接行う。上限が 20 GiB と大きく、Lambda を通すとメモリとタイムアウトの制約に触れるため
- ジョブの状態は、抽出バッチが書かず、Batch の状態から求める。OOM や中断で `PROCESSING` のまま残らず、処理状況画面が失敗を見つけられる ([ジョブとステータス](../term/job.md)の「理由」)
- 初回のクリップは抽出の中で切り出す。見どころ確認画面を開いた時点で、全クリップが再生できる ([抽出バッチ](../batch/extract.md)の「理由」)

