# 匿名化特徴量の収集バックエンド — 設計（2026-12-17。設計だけ。稼働はしない）

フェーズ2 の残り（`docs/RULES.md` の「匿名化特徴量の収集バックエンド（Cloudflare Workers + D1 か Supabase 無料枠、同意チェックボックス必須）」）の設計。
**この文書の範囲は設計と試作まで**。外部アカウントの作成・規約同意・初回稼働は RULES どおり社長の判断で、自動作業ではやらない。
社長に決めてもらう点は末尾の「社長に聞くこと」に 3 つだけまとめた。

## 1. 目的

- `docs/accuracy.md` の「本物の犬 20 件で的中率」を、飼い主が教えた正解ラベルで測る（いまは 0 件。ESC-50・FSD50K には気持ちのラベルが無い）。
- 正解ラベル付きの塊がたまったら、保留している改良（MFCC c3 の 9 本目、`uneven`、`rough`、直し案 C の 0.4 と 0.8 秒）を数字で決める。
- 集めるのは **端末がすでに localStorage に保存している「特徴量と正解」だけ**。音声は送らない（`docs/RULES.md` 技術方針、画面の注意書き「音声そのものは保存も送信もしません」と矛盾しない）。

## 2. 送るもの・送らないもの

送るのは「飼い主が正解をタップした瞬間」の 1 件（`app.js` の `label(k)` が `samples` に push しているものとほぼ同じ）。

| 項目 | 中身 | いまの保存（`samples[]`） | 備考 |
|---|---|---|---|
| `id` | 端末が作る乱数の UUID（1 件ごと） | なし | 二重送信の防止（サーバー側で UNIQUE）。再送しても 1 件 |
| `f` | 特徴量 8 つ `n, dur, gap, f0, cent, gapCv, durCv, lvlDrop` | `f` | 数字 8 つだけ。将来 `mfcc3` が増えても同じ形（増えるだけ） |
| `label` | 飼い主が教えた気持ち（6 つのキー） | `label` | |
| `pred` | そのときの判定 1 位 | `pred` | 的中率の分子 |
| `scores` | 6 つの %（`predict()` の戻り、小数 2 桁） | なし | 「2 位との差（自信）」を後から集計するため。無くても困らない候補 |
| `src` | `mic` か `file` | `src` | |
| `second` | 2 段目で拾った塊か（`a.secondStage && n > 0`） | なし | 遠吠え・長い声の件数を数えるため |
| `dog` | 犬の声チェックの犬らしさ（0〜1、届いていなければ null） | なし（`current.dog` には一時的にある） | 既定オンの判断材料（plan #14 設計メモ 10 (vi)〜(viii)） |
| `nSamples` | 教えた時点の端末の学習件数 | なし | 「育つほど当たるか」を見る（kNN の重み n/(n+8) の効き） |
| `t` | 教えた時刻を **1 時間単位に丸めた** ISO 文字列（UTC） | `t`（ミリ秒） | 分・秒は要らない。丸めるほど個人の特定から遠ざかる |
| `app` | `sw.js` の VERSION（例 `wl-v19`） | なし | 判定ルールが変わった前後を分けるため |
| `dev` | 端末ごとの乱数 ID（UUID。初回に作って localStorage に置く。**付けるかは社長の判断**、下の 7-2） | なし | 「同じ犬の 20 件」を束ねるため。無ければ 1 件ずつ独立に扱う |
| `v` | この形式のバージョン `1` | | |

**送らないもの（一覧。コードにも入れない）**: 音声・波形・RMS の配列、犬の名前（`wl` の `dog`）、飼い主の名前、メールアドレス、IP アドレス（Worker は見えるが **D1 には書かない**）、User-Agent の全文（OS の大分類 `ios / android / other` を送るかも含めて、いまは送らない）、位置情報、Cookie、広告 ID、`samples` の履歴まるごと（送るのは今回の 1 件だけ）、「なぜ」の文、セリフ。

1 件の大きさは約 400 バイト。JSON の例:

```json
{ "v": 1, "id": "7a9c…", "dev": "f31e…", "t": "2026-12-17T10:00:00Z", "app": "wl-v19",
  "f": { "n": 4, "dur": 0.14, "gap": 0.42, "f0": 612, "cent": 1540, "gapCv": 0.31, "durCv": 0.2, "lvlDrop": 1.2 },
  "label": "alarm", "pred": "play", "scores": { "alarm": 0.31, "threat": 0.05, "demand": 0.12, "play": 0.33, "lonely": 0.07, "excited": 0.12 },
  "src": "mic", "second": false, "dog": 0.86, "nSamples": 7 }
```

## 3. 同意（RULES: チェックボックス必須）

- **既定オフ**。設定パネル（いまの「犬の声チェック」の下）にトグルを 1 つ足す。オフの間は 1 バイトも送らない（`fetch` 自体を呼ばない。E2E で固定する）。
- 文言案（確定は社長。「推測」「音声は送らない」「いつでも止められる」の 3 点が入っていればよい）:
  > **判定の改善に協力する（任意）**
  > 正解を教えたとき、その声の **特徴（数字 8 つ）と教えた気持ち** だけを匿名で送ります。音声・名前・連絡先は送りません。集めた数字は判定ルールの改善と的中率の計測に使い、`docs/accuracy.md`（公開）に件数と割合として載ることがあります。いつでもオフにできます（オフにすると以後は送りません）。
- 送信先 URL が設定ファイル（`app/collect.json`、`affiliate.json` と同じ流儀で **空のまま置く**）に無いときは、トグル自体を出さない。→ 社長が URL を入れるまで、公開ページには同意のトグルも送信も現れない。これが「初回稼働は社長の判断」を仕組みで守る形。
- 撤回: トグルをオフにするだけで以後は送らない。送信済みの削除は、`dev` を付ける案なら「この端末から送った分を削除」ボタン（`DELETE /v1/samples?dev=…`）で可能。付けない案では削除できない（匿名で束ねられないため）ので、文言に「送った後の取り消しはできません」を足す。
- 同意の記録: 端末の localStorage に `wl.collect = on` とオンにした時刻だけ。サーバーには同意の記録を置かない（送られてくること自体がオンの証拠。個人を結び付けない）。

## 4. 端末側（`app/`）の作り

- `app/js/collect.js`（新規、約 60 行、純粋関数中心）
  - `buildPayload({ feats, label, pred, scores, src, secondStage, dog, nSamples, now, app, dev })` → 上の JSON（`t` の丸め、数字の丸め、キーの固定）。単体テストで「音声・名前が入る余地が無い（キーの一覧が固定）」と「`f` が 8 つ」を固定。
  - `validate(payload)` → サーバーと同じ検査（型・範囲: `n` 1〜200、`dur` 0〜10 秒、`f0` 0〜2000、`cent` 0〜8000、`lvlDrop` 0〜40、`label`/`pred` は 6 キー）。端末とサーバーで同じ関数を使う（Worker は `app/js/collect.js` を import できる構成にする）。
  - `enqueue / flush`: 送信に失敗した件は `wl.collect.queue`（上限 50 件、古い順に捨てる）に置き、次に教えたとき・次回起動時に送り直す。`fetch(url, { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' } })`。応答が 2xx か 409（重複）なら消す。
- `app.js` の `label(k)` の末尾に `maybeCollect(...)` 1 行。オフ・URL 無し・オフラインなら即 return。判定・保存の流れは変えない（失敗しても toast は出さない。静かに次回へ）。
- `index.html`: 設定パネルにトグル 1 つ、注意書きの「送信もしません」を「送信もしません（判定の改善に協力をオンにしたときだけ、特徴量と正解を匿名で送ります）」に。
- `sw.js`: 送信先は外部オリジンなので SW は触らない（いまの「フォント以外は respondWith しない」のまま）。VERSION は上げる。
- E2E: 既定オフで `fetch` が 1 回も飛ばないこと、`collect.json` が空ならトグルが無いこと、（偽の送信先で）オンにして教えると 1 件 POST されて中身に音声・名前が無いこと、失敗 → キュー → 再送。

## 5. サーバー側（2 案）

| | **案 A: Cloudflare Workers + D1** | 案 B: Supabase（Postgres + PostgREST） |
|---|---|---|
| 無料枠 | Workers 10 万リクエスト/日、D1 10 万行書き込み/日・500 万行読み/日・5 GB | DB 500 MB、API 無制限だが **1 週間アクセスが無いとプロジェクトが一時停止**（手で再開） |
| 必要なもの | Cloudflare アカウント 1 つ（アクセス解析で Cloudflare Web Analytics を勧めているので **同じアカウントで済む**） | Supabase アカウント（GitHub でログイン＝OAuth） |
| 置くコード | Worker 1 本（約 120 行）＋ `schema.sql`。ローカルは `wrangler dev --local`（Miniflare）でアカウント無しで動く → 自動作業で試作・テストまで可能 | SQL と RLS（行レベルの権限）設定。匿名キー（anon key）を公開ページに埋めることになるので、**INSERT だけ許す RLS を正しく書かないと全件読める** |
| CSV の取り出し | `wrangler d1 export` か、`GET /v1/export?token=…`（Worker の secret）で CSV。社長の PC のブラウザで URL を開くだけ | ダッシュボードの Table Editor から CSV |
| 乱用対策 | Worker で 1 件 2 KB 上限・JSON 検査・**端末（`dev`）または IP ごとに 1 日 300 件**（IP は数えるだけで保存しない。`dev` 無しなら IP だけ）。Turnstile（人間確認）は要らない規模 | PostgREST の rate limit は無料枠では弱い。Edge Function を挟めば同じことができるが手間は A と同じ |
| フェーズ3 の仮予約フォーム | 同じ Worker に `/v1/reserve`、同じ D1 に **別テーブル**（メールは個人情報なので別扱い・別同意。この設計の外） | 同じプロジェクトに別テーブル |
| 自動作業で先にできる範囲 | Worker・schema・単体テスト（ハンドラ関数を Node で直接呼ぶ）・`wrangler dev --local` での疎通まで。**デプロイはアカウントが要るのでしない** | SQL・RLS の文面まで。動かす場所が無い |

**推奨は案 A**（アカウントが 1 つで済む、停止しない、乱用対策とフェーズ3 の相乗り、ローカルで試作が完結する）。ただし決めるのは社長（アカウント＝社長の名義になるため）。無料枠の数字はこの作業環境の知識（2026 年前半時点）で書いたもので、この環境からは各社のページに届かず確かめていない。**アカウントを作る前に社長が料金ページで見直す**。規模の見積もり: 1 件 400 バイト × 1 日 2,000 件でも 0.8 MB/日・年 300 MB なので、どちらの無料枠でも数年は入る。

### D1 のテーブル（案 A）

```sql
CREATE TABLE samples (
  id        TEXT PRIMARY KEY,          -- 端末が作った UUID（重複は 409）
  dev       TEXT,                      -- 端末 ID（社長の判断で NULL 固定も可）
  t         TEXT NOT NULL,             -- 1 時間単位の ISO（端末が丸めたもの。サーバーでも丸め直す）
  received  TEXT NOT NULL,             -- サーバーが受けた時刻（1 時間単位に丸める）
  app       TEXT NOT NULL,             -- wl-v19 など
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
CREATE INDEX samples_t ON samples (t);
CREATE INDEX samples_dev ON samples (dev);
```

IP・User-Agent・Cookie の列は **作らない**（Worker のログも既定の短期ログ以外は残さない）。

### Worker の入口

- `POST /v1/samples`: JSON 1 件。`Origin` が `https://bunpitsuka.github.io` のときだけ CORS を返す（ほかは 403）。`validate()` が通らなければ 400、`id` が既にあれば 409、1 日の上限を超えたら 429。成功 201。本文は空。
- `DELETE /v1/samples?dev=<uuid>`: その端末から送った分を消す（`dev` を付ける案のときだけ）。
- `GET /v1/export?token=<secret>`: 全件 CSV（社長だけ。secret は Worker の環境変数、リポジトリには入れない）。
- `GET /v1/stats`: 件数・ラベル別の内訳・的中率（`label = pred` の割合）を JSON で。公開してよい数字だけ（個別の行は返さない）。毎晩の `lab-yamnet` か日報がこれを読めば、`docs/accuracy.md` の「本物の犬 20 件」が自動で埋まる。

## 6. 的中率の計算（集めた後）

- 分母: `src = 'mic'` の件（録音ファイルは飼い主が選んだ音なので別枠）。分子: `label = pred`。6 択の当てずっぽうは 17%。
- 「育った後」の見方: `n_samples ≥ 10` の件だけで同じ比率を出す（kNN が効いているか）。
- 注意: ラベルは飼い主の主観で、同じ声でも人によって違う。20 件は「的中率を書き始める最低限」であって、ルールの数字を動かすのは 100 件（1 気持ち 10 件以上）を目安にする（`docs/accuracy.md` に書くときはこの但し書きを添える）。

## 7. 社長に聞くこと（これが決まるまで動かさない。日報の「社長に聞きたいこと」に転記）

1. **置き場所**: 案 A（Cloudflare Workers + D1。アクセス解析と同じアカウント）でよいか。アカウント作成・規約同意は社長。→ よければ、自動作業は Worker と schema と単体テストを `worker/` に用意し、社長は `npx wrangler login` → `npx wrangler deploy` → 出てきた URL を `app/collect.json` に入れる、の 3 手で稼働（手順書を同時に書く）。
2. **端末ごとの匿名 ID（`dev`）を付けるか**: 付けると「同じ犬で 20 件」を束ねられ、本人が後から削除もできる。付けないと 1 件ずつ独立で削除不可。どちらも名前・連絡先とは結び付かない。設計の推奨は **付ける**（乱数 UUID、いつでも作り直せる「ID をリセット」ボタン付き）。
3. **同意文言とプライバシーの一文**: 3 節の案でよいか。あわせて、公開ページのどこかに「集めるもの・集めないもの」（2 節の一覧）を載せる場所（注意書きの下に折りたたみ、か `docs/` のページへのリンク）。

## 8. 順番（決まってから。1 晩 1 つ）

1. `app/js/collect.js` の純粋関数（`buildPayload`・`validate`）と単体テスト。`app/collect.json` を空で置く。トグルはまだ出さない（URL が空なので出ない）。**→ 2026-12-18 完了**（単体テスト 7 本、sw wl-v20。`validate()` の範囲は 4 節のとおり＋ `t` は「HH:00:00Z」の形だけ、`app` は `wl-v数字`、`id`／`dev` は UUID の形、JSON は 2 KB まで。1 件は bark4 で 371 バイト）。
2. `worker/`（`index.mjs`・`schema.sql`・`wrangler.toml`）と、ハンドラを Node から直接呼ぶ単体テスト（D1 の代わりに配列）。`wrangler dev --local` で `curl` の疎通を日報に。**→ 2026-12-19 に `index.mjs`・`schema.sql`・`README.md`（社長の 5 手）と単体テスト 9 本まで完了**（`memoryStore` と `d1Store` が同じ 5 つの関数。stats は 6 節のとおり mic だけで的中率、`n_samples ≥ 10` の行、0 件なら null。export は `EXPORT_TOKEN` 未設定なら 403）。残り＝`wrangler.toml`（`database_id` はアカウントができてから）、wrangler を devDependencies に入れて `wrangler dev --local` の疎通 → 7 節の 1 の返事待ち。**→ 2026-12-22 に `wrangler.toml` の雛形を置いた**（`name = wanlingual-collect`、`main = index.mjs`、D1 binding `DB`／`database_name = wanlingual`／`database_id = ""`（空欄＝このままでは deploy できない。社長が `d1 create` してから書く）、`workers_dev = true`、`send_metrics = false`、`[observability] enabled = false`（IP が Cloudflare のログに残らないように）。アカウント ID・`EXPORT_TOKEN` は書かない。単体テスト +1 で index.mjs の `env.DB`・README の `d1 create wanlingual` との一致と、ID・合言葉が空であることを固定。README の 5 手は `cd worker` してから、`d1 execute` は `--remote`）。残り＝wrangler を devDependencies に入れて `wrangler dev --local` の疎通（`npm install` が増えるので 7 節の 1 の返事が「案 A」になってから）。
3. `app.js` の配線（`label()` の末尾 1 行、キュー、設定トグル、注意書き）と E2E。`sw.js` の VERSION。ここまでが「試作」。**→ 2026-12-21 にトグル・注意書き以外を完了**（`collect.js` に `isEnabled / setEnabled`（localStorage `wl.collect`、既定オフ）・`loadConfig`・`loadQueue / saveQueue`（`wl.collect.queue`）・`send`（2xx は送れた、409・400・413 など 4xx は捨てる、429・5xx・ネット無しは残す）・`flush`（古い順、止まったら残りを返す）・`maybeCollect`・`resendQueued`（起動時）。`app.js` は `label()` の末尾で `maybeCollect(collectUrl, …)` を呼び、`showResult()` が `current` に `scores`・`second` を持つようにした。`app` 欄は新しい `app/js/version.js` の `APP_VERSION`（sw.js の VERSION と同じ値、単体テストで一致を固定）。`dev` は null のまま（7 節の 2 の返事待ち）。単体テスト +8（150 本）、E2E +2 × 2 端末（既定では POST が 1 回も飛ばず何も保存されない／偽の送信先＋同意オンで 1 件 POST・中身に音声・名前が無い・失敗 → キュー → 再送・同意オフに戻せば送らない）。sw **wl-v21**。**公開ページでは `collect.json` が空なので動きは変わらない**。残り＝設定トグルと注意書きの文言（7 節の 3）、`dev`（7 節の 2）。）
4. **社長**: アカウント → deploy → `collect.json` に URL。ここが「初回稼働」。
5. `GET /v1/stats` を毎晩の日報の「数字」に出す。20 件たまったら `docs/accuracy.md` に最初の的中率。

## 9. 決めないこと・この設計の外

- 音声そのものを集める設計はしない（RULES）。「特徴量を増やしたいときは端末側で計算してから送る」のまま。
- 仮予約・メール（フェーズ3）は別の同意・別のテーブル・別の設計書。この Worker に相乗りはできるが、この文書では扱わない。
- 個人情報保護法上の扱い（匿名の数字 8 つと乱数 ID が「個人情報」に当たるか）は当方では断定しない。プライバシーの一文と公開前の確認は社長の判断（必要なら専門家）。
