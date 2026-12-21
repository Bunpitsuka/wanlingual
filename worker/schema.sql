-- worker/schema.sql — 収集バックエンド（案 A）の D1 テーブル（docs/backend-design.md 5 節と同じ）。
-- IP・User-Agent・Cookie の列は作らない。音声の列も無い（特徴量 8 つと正解・判定だけ）。
-- 適用（社長の手、アカウントができてから）: cd worker && npx wrangler d1 execute wanlingual --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS samples (
  id        TEXT PRIMARY KEY,          -- 端末が作った UUID（重複は 409）
  dev       TEXT,                      -- 端末 ID（社長の判断で NULL 固定も可）
  t         TEXT NOT NULL,             -- 1 時間単位の ISO（端末が丸めたもの。サーバーでも丸め直す）
  received  TEXT NOT NULL,             -- サーバーが受けた時刻（1 時間単位に丸める）
  app       TEXT NOT NULL,             -- wl-v20 など
  label     TEXT NOT NULL CHECK (label IN ('alarm','threat','demand','play','lonely','excited')),
  pred      TEXT CHECK (pred IN ('alarm','threat','demand','play','lonely','excited')),
  src       TEXT NOT NULL CHECK (src IN ('mic','file')),
  second    INTEGER NOT NULL DEFAULT 0,
  dog       REAL,                      -- 犬らしさ。無ければ NULL
  n_samples INTEGER,
  n INTEGER NOT NULL, dur REAL NOT NULL, gap REAL NOT NULL, f0 REAL NOT NULL, cent REAL NOT NULL,
  gap_cv REAL NOT NULL, dur_cv REAL NOT NULL, lvl_drop REAL NOT NULL,
  scores    TEXT                       -- 6 つの % の JSON 文字列（無ければ NULL）
);
CREATE INDEX IF NOT EXISTS samples_t ON samples (t);
CREATE INDEX IF NOT EXISTS samples_dev ON samples (dev);
