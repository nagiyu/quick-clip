# CLAUDE.md

## 運用ルール

運用ルール・skill・agent・docs は [nagiyu-platform](https://github.com/nagiyu/nagiyu-platform) にある。
このリポジトリだけでセッションが始まったら、nagiyu-platform を add_repo で足して、その CLAUDE.md を読むこと。

## このリポジトリ固有のこと

- サービスのリポジトリのテンプレート。中身は、サービスに共通の部分 (作った直後の手順・ワークフローの骨格・GitHub Actions 用のロール) だけで、アプリとアプリのスタックは持たない。テンプレートのリポジトリには、デプロイ先が無いので、`deploy.yml` は、リポジトリ名の条件で止めている
- サービスごとに違う値は、`infra/lib/service.ts`・`deploy.yml` の `STACK_PREFIX`・`infra/package.json` の `name` の 3 か所に集めている
- `docs/` の文書は frontmatter の `sources` と `sources_hash` で出典を持ち、PR で `.github/workflows/docs-sources.yml` が検査する。`sources` のコードを変えて落ちたら、文書の本文が今のコードと合っているかを見直してから、コメントに出るハッシュを `sources_hash` に書く
- `infra/` は CDK のアプリで、ルートとは別の npm プロジェクト。`npm ci` と各 script は `infra/` で行う
