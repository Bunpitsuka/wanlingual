# ワンリンガル — 作業ディレクトリ

犬の鳴き声から気持ちを**推測**して、飼い主が正解を教えると「うちの子専用」に育つスマホ用 PWA。本物の翻訳ではない。

- 指示書: リポジトリ直下の `WANLINGUAL_BRIEF.md`（社長作成）と `WANLINGUAL_ADDENDUM.md`（技術補足）
- 計画と進捗: `docs/plan.md` ／ 公開手順: `docs/deploy.md` ／ 精度記録: `docs/accuracy.md` ／ 収益化の目途: `docs/monetization.md` ／ データセット調査: `docs/datasets.md` ／ 収集バックエンドの設計（稼働はしていない）: `docs/backend-design.md` ／ 日報: `docs/daily/`
- 出発点: `prototypes/`（claude.ai の Artifact から取り出した試作2本。**参照用。実装は `app/`**）

## 構成

```
app/                 PWA 本体（静的サイト。このフォルダをそのまま公開する）
  index.html         画面
  css/app.css        デザイン（LCD風の緑パネル、DotGothic16 / Zen Kaku Gothic New、ライト／ダーク）
  js/features.js     特徴量抽出（吠え検出、ピッチ、スペクトル重心、声の大小のばらつき lvlDrop。しきい値の「2 段目」opts.secondStage は
                     声が塊いっぱいに続いて 0 回になったときだけ app.js がマイクの塊に掛け直す。録音ファイルには掛けない）
  js/classify.js     判定（ルール + kNN。kNN は 8 次元で lvlDrop も見る。ルールはまだ lvlDrop を見ない）、判定の「なぜ」（効いた特徴を言葉に。2 段目で拾った塊には
                     「声が続いていました（x.x秒）」の一言 continuedNote を添える＝表示だけ。録音ファイルで 0 回のときの一言 noBarkHint も
                     音が大きいのに切れ目が無い＝鳴きっぱなし か 小さい か で分ける＝表示だけ）、育成度
  js/store.js        保存（localStorage。特徴量と正解だけ。音声は保存しない）
  js/mic.js          マイク常時監視 → 吠えの塊を切り出す
  js/dogcheck.js     犬の声チェック（YAMNet。**既定オフ**。画面下の「設定」トグルか `?dogcheck=on` でオン。オンのときだけ監視開始後に裏で
                     tfjs（SRI 付き）とモデルを読む。犬らしさが低い音は判定を薄く表示して「犬の声ではないかも」と添える。教えれば通常どおり覚える）
  js/collect.js      「判定の改善に協力する（任意）」で送る 1 件を作る・検査する純粋関数（buildPayload / validate）と端末側の配線
                     （同意 wl.collect は既定オフ、送れなかった件のキュー wl.collect.queue、maybeCollect / resendQueued。docs/backend-design.md）。
                     app.js の label() の末尾から呼ぶが、送信先 URL が collect.json に無い間は何もしない（fetch は 1 回も飛ばない。E2E で固定）。
                     同意のトグルはまだ画面に無い（文言は社長の返事待ち）。collect.json は空のまま（入れるのは社長）
  js/version.js      アプリの版 APP_VERSION（sw.js の VERSION と同じ文字列。単体テストで一致を固定。送る 1 件の app 欄に入る）
  js/voice.js        セリフの読み上げ: 端末にある日本語の声を選び、気持ちごとに高さ・速さを少し変える（声はネットから取らない）
  js/app.js          画面の配線
  sw.js              オフライン用 service worker（更新時は VERSION を上げる。外部オリジンはフォントだけキャッシュし、tfjs・モデルには触らない）
  manifest.webmanifest, icons/   OGP 画像 icons/og.png は `npm run og`（tools/og-image.mjs）で作り直す
  lab/yamnet.html    フェーズ2の試作: YAMNet で「犬の声か、それ以外か」（本体とは別ページ。tfjs は CDN 固定版）
tests/
  unit/              node --test（特徴量・判定・育成度）
  e2e/               Playwright（Android / iPhone 相当のエミュレーション、偽マイク）
  fixtures/          合成した吠え声 WAV
  real/              社長の本物の犬の録音＋正解（まだ無い。gitignore＝リポジトリには入れない。来たら docs/accuracy.md 冒頭の「正解ラベルが来たら、何を順に測るか」の順で測る）
  lab/               試作の確認スクリプト（GitHub Actions lab-yamnet で実行）。fetch-data.mjs が ESC-50 等の検証データを
                     tests/lab/data/ に落とす（gitignore。NC ライセンスなので検証のみ）。features-check.mjs は本体の検出器
                     （ファイル全体と、本体と同じ塊ごとの lvlDrop・MFCC の表も）、yamnet-check.mjs は YAMNet に本物の音を通して表を出す（ファイル全体、本体と同じ「吠えの塊」ごと、
                     塊を前後に広げて最低 2〜3 秒にしたもの）。
                     dogcheck-probe.mjs は本体の dogcheck.js を本体のページの中で本物の tfjs・モデルに通す。
                     sri-check.mjs は CDN の tf.min.js のハッシュが app/lab/yamnet.js の TFJS_SRI と一致するか確かめる。
                     highlights.mjs は最後に「今夜の要点」3 行（吠え検出率・塊の犬らしさ・くんくん／うなり が吠えから離れたか）を Summary と注釈に出す
                     timing.mjs は lab-yamnet の各 step を `run <ラベル> -- <コマンド>` で包んで所要秒を out/timing.json に積み、最後の `report` が「run の内訳」（合計・枠 40 分の割合・step ごとの分:秒と割合、30 分超なら warning）を Summary と注釈に 1 行で出す（2027-01-01）
                     playpant.mjs / playpant-check.mjs は Dog play pant（Zenodo。Readme は CC BY-NC 4.0 → 検証専用）の注釈 zip（Raven・Praat の表、2 層）を読んで、声の種類（うなり・くんくん・吠え・息 …）ごとの件数と長さを Summary に出す。音声 zip（377 MB、PLAYPANT_AUDIO=1 のとき）があれば WAV 30 本の一覧と、
                     2 層目の時刻で切り出した塊（種類ごと 20 本まで、違う種類が混ざった塊は mixed/、data/playpant/clips/）。features-check.mjs がその塊を種類ごとの
                     lvlDrop・MFCC・ピーク dBFS・「拾えなかった理由」の表にする（ESC-50・CC0 の表とは別）。切り出しの索引 clips/clips.json
                     （種類・混ざりの中身「うなり+吠え」・注釈の回数）も置き、1 本ごとの表と「混ざり の中身ごと」「犬の声同士／人の声入り」の行に出す。
                     混ざり は犬の声同士 20 本・人の声入り 5 本の別枠で、中身の組み合わせごとに塊の数に比例して取る（apportion。組み合わせの中の回し始めは前の組み合わせの続き）。
                     同じ塊を「前を足して最低 2 秒」にしたもの（本体 dogcheck.js が YAMNet に渡す形、widenClip）も data/playpant/wide/ に置き、yamnet-check.mjs が
                     wide/ を YAMNet に通して種類ごとの犬らしさの表（playpantYamnetReport）を出す（ESC-50・CC0 の表とは別、out/playpant-yamnet.json。
                     塊そのまま clips/ は wide/ が無い本だけ。両方通して比べるなら PLAYPANT_NARROW=1。2026-12-01）
                     growl.mjs は うなり を拾う数字の下調べ（plan #13b 設計メモ 8、2026-12-04）: 本体 pitch() の直し案 pitchStrict（貼り付き対策）と「ざらつき」acPeak を
                     声 1 回ごとに本体と同じ窓で出し、features-check.mjs が種類ごとの表（貼り付き・取れない・acPeak・cent）を最後に足す。本体には入れていない
                     thrcap.mjs は しきい値の「2 段目」（本体 features.js の opts.secondStage と同じ式）で拾えるようになる塊と副作用を数え、2 段目で拾えた塊には
                     本体と同じ判定を掛けて「ルール判定 1 位」の内訳（遠吠え・長い うなり がどの気持ちに落ちるか）も Summary に出す（2026-12-13）
                     howlrule.mjs は「遠吠え が 威嚇 に落ちる」件の直し案 A／B／C（「とても長い 1 声」howl を さみしい に足す／威嚇 の lowP を弱める）を机上で当てて、
                     種類ごとに「ルール 1 位が変わる単位の数」と長い声の一覧を Summary に出す（plan #13b 設計メモ 10、2026-12-14。本体には入れていない）。
                     2026-12-15: howl の始まりを 1.0 秒に寄せた C′ を同じ表に並べ、yamnet-check.mjs が FSD50K の長い声の単位に YAMNet の犬らしさ・上位クラスを添える
                     resample.mjs は検証用のサンプリング周波数の変換（窓付き sinc、純粋関数。2026-12-24）。fixtures・ESC-50 の 44.1 kHz をスマホの 48 kHz に上げて本体の数字が同じ帯かを
                     単体テスト（features.test.mjs「サンプリング周波数」）で固定するのに使う。本体の resampleTo16k（YAMNet 用の荒い変換）とは別
                     octave.mjs は 声 1 回の f0 の「オクターブ飛び」（picks が 1/2・2 倍に割れて中央値がどちらでもない数字になる）の直し案 A／A′／B／C／D／D′ を塊に当て、
                     元の sr と 44.1 ↔ 48 kHz のもう一方で「1 位が変わる塊」を種類ごとに数える表を features-check.mjs の最後に出す（plan #13b 設計メモ 8、2026-12-25。D／D′ は 12-26。本体には入れていない。
                     結論: 副作用の小さい D／D′ は sr の飛びに効かず、効く A′／C は吠えの 13% の声を 1 オクターブ上げる → 正解ラベル待ち）
                     real-check.mjs は正解ラベル付きの本物の犬（アプリの「学習データをコピー」の JSON を tests/real/*.json に置く）で、docs/accuracy.md 冒頭の表の
                     順 0（ルールのみ／アプリの pred／kNN leave-one-out の的中率、正解 × 判定の 6×6、mic／file 別）と順 1〜4 の label 別の分布を Markdown で出す
                     （`node tests/lab/real-check.mjs [JSON|フォルダ|<気持ち>/x.wav ...]`。2026-12-28。本物のラベルはまだ 0 件、単体テストは fixtures から作った偽の 10 件で固定。lab-yamnet では動かさない。
                     2026-12-29: 録音ファイル tests/real/<気持ち>/*.wav|m4a|mp3（フォルダ名が正解）も受ける。本体と同じ analyzeSamples()、m4a・mp3 は Chromium で .wav に（元の sr のまま）。
                     2026-12-30: 録音の件には MFCC c3（16 kHz、features-check と同じ出し方）が付き、表の列と順 3 (b) の label 別の表に出る。
                     2026-12-31: 録音の件には「ざらつき」acPeak（growl.mjs toneOfEvents と同じ出し方）も付き、表の列と順 2 (b) の label 別の表に出る。残りは順 5 octave.mjs）
worker/              収集バックエンド（案 A: Cloudflare Workers + D1）の試作。**デプロイしていない**（置き場所は社長の判断）。index.mjs の handle() が
                     POST/DELETE /v1/samples・GET /v1/export（CSV、token）・GET /v1/stats（的中率など公開してよい数字だけ）を返す。検査は app/js/collect.js と同じ validate()。
                     保存先は配列（テスト）か D1。schema.sql はテーブル、wrangler.toml は設定の雛形（database_id は空欄）、README.md は社長の 5 手。
                     単体テスト tests/unit/worker.test.mjs（wrangler もアカウントも不要）
tools/og-image.mjs   OGP 画像（app/icons/og.png）の生成。mascot.js の絵と本体の色・フォントで HTML を組み、Playwright の Chromium で撮る
tools/screenshots.mjs  docs/screenshots/ を E2E の絵（tests/e2e/screenshots/）から更新する（`npm run test:e2e && npm run shots`）
tools/mfcc-bench.mjs   plan #13 の下調べ: ライブラリ無しの自前 MFCC（13 次元）の手順と、1 秒あたりの処理時間の計測（`node tools/mfcc-bench.mjs`。本体には入れていない。
                     lab-yamnet の features-check.mjs が声 1 回ごとの MFCC の表を出すのに mfccOfEvents() を使う）
.github/workflows/pages.yml   main に push → GitHub Pages へ自動デプロイ（test job で単体テスト → deploy job）
.github/workflows/lab-yamnet.yml  main に push → 本物の犬の音（ESC-50・CC0 5 本、Dog play pant の注釈）を Actions で取得し、検出・YAMNet・lvlDrop・MFCC の表と「今夜の要点」3 行を Summary に出す
.github/workflows/lab-fsd50k-audio.yml  手で起こす（workflow_dispatch）だけ。FSD50K の eval 音声 zip（6.26 GB・分割 2 つ）を 1 度だけ落とし、CC0 の犬のクリップだけ抜いて成果物 fsd50k-cc0 に残す（tests/lab/fsd50k-audio.mjs・zipbig.mjs）
                     （actions はどちらも Node.js 24 で動く版: checkout / setup-node / upload-artifact v7、configure-pages v6、upload-pages-artifact v5、deploy-pages v5。2026-11-22）
```

## 動かす

```
npm run serve        # http://localhost:4173 （localhost ならマイクが使える）
npm run test:unit
npm run test:e2e     # 初回は npm install と npx playwright install chromium
npm run shots        # E2E の絵で docs/screenshots/ を更新（画面を変えたら E2E のあとに）
```

- `app/` を変えたら `app/sw.js` の `VERSION` と `app/js/version.js` の `APP_VERSION` を同じ値で上げる（例 `wl-v20` → `wl-v21`。食い違うと単体テストが落ちる）。テストが通らない変更は push しない。
- `npm run shots` は画面を変えた夜だけ。E2E が撮った絵と docs の絵をバイト単位で比べ、同じ絵は触らない（`tools/screenshots.mjs` の `SHOTS` 表がどの絵を置くかを決める）。
- この作業環境では Chromium の置き場を指す必要があることがある: `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome npm run test:e2e`（無ければ `npx playwright install chromium`）。
- push 後の確認: `gh run list -R Bunpitsuka/wanlingual --limit 3` で `deploy-pages`（約 35 秒）と `lab-yamnet`（約 20〜26 分）が success になること。
