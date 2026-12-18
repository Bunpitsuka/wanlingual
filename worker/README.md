# worker/ — 収集バックエンド（案 A: Cloudflare Workers + D1）の試作

**デプロイしていない**（`docs/backend-design.md` 7 節の 1 が決まるまで。アカウント作成・規約同意は社長）。
公開ページ（`app/`）からもまだ呼んでいない（`app/collect.json` の `url` が空）。

- `index.mjs` — 入口。`handle(request, env, store)` が `POST /v1/samples`（201／400／403／409／413／429）、`DELETE /v1/samples?dev=`、`GET /v1/export?token=`（CSV）、`GET /v1/stats`（公開してよい数字だけ）を返す。検査は端末と同じ `app/js/collect.js` の `validate()`。保存先は `memoryStore()`（配列。テスト用）か `d1Store(env.DB)`。
- `schema.sql` — D1 のテーブル（IP・UA・Cookie・音声の列は無い）。
- 単体テスト: `tests/unit/worker.test.mjs`（`npm run test:unit`。wrangler もアカウントも要らない）。

## 社長の手（置き場所が案 A に決まったら）

1. Cloudflare アカウント → `npx wrangler login`
2. `npx wrangler d1 create wanlingual` → 出てきた `database_id` を `wrangler.toml`（置き場所が決まってから追加する）に書く
3. `npx wrangler d1 execute wanlingual --file=worker/schema.sql`
4. `npx wrangler secret put EXPORT_TOKEN`（CSV を取り出すときの合言葉。リポジトリには入れない）
5. `npx wrangler deploy` → 出てきた URL を `app/collect.json` の `url` に入れる（ここが初回稼働）

CSV の取り出し: ブラウザで `https://<worker の URL>/v1/export?token=<合言葉>` を開く。
