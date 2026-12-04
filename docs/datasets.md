# 公開データセットの洗い出し（犬の鳴き声、ライセンス確認つき）

フェーズ2の下調べ（2026-11-02 自動作業、**2026-11-23 見直し**）。目的は2つ: (1) YAMNet の「犬か犬以外か」のしきい値を決める材料、(2) 6つの気持ちの判定ルールを見直す材料。
ダウンロードは GitHub Actions `lab-yamnet` の中だけで行い（`tests/lab/fetch-data.mjs`、`tests/lab/data/` は gitignore）、リポジトリには音声を入れない。アカウント作成や規約同意が要るものは社長の判断事項。

## 2026-11-23 の見直し（増えたもの・変わったこと）

- **mp3 のデータセットも Actions の表に入れられるようになった**（2026-11-20）。`tests/lab/decode.mjs` が Playwright の Chromium の Web Audio で mp3 → WAV に復号する（ffmpeg 不要、元のサンプリング周波数のまま）。FSD50K や Freesound 由来の mp3/ogg も、ライセンスが CC0 / CC BY なら `fetch-data.mjs` に足して `features-check.mjs`・`yamnet-check.mjs` の表に出せる。
- **新顔: Dog play pant — 犬と人の遊びの場面の犬の声（Zenodo 18972388、2026-03 公開）**。**ライセンスは要注意（2026-11-25）**: Zenodo の記録ページは CC BY 4.0 と表記しているが、データ内の `06 Readme.txt` は「Creative Commons Attribution–NonCommercial 4.0 International (CC BY-NC 4.0)」と書いている。食い違いは安全側に倒して **CC BY-NC 扱い＝ESC-50 と同じ検証専用（製品に組み込む学習データにはしない。件数・分布の表を docs に書くのは可）**にした。 Zenodo の記録 JSON（API）のライセンス欄も `cc-by-4.0`（run 45460742671）で、記録ページと同じ。食い違いは投稿者側の記入の問題と思われ、当方では決められないので NC 扱いのまま。音声 zip（376.7 MB）は Actions から 155 秒で落ち、WAV 30 本・124.7 分・48 kHz（モノラル 16 bit 26、ステレオ 16 bit 3、P-01 は整数 32 bit）、注釈と幹で 30/30 結べた。ウィーン大学・ELTE（ブダペストの BARKS Lab）・デューク大学・ウィーン獣医大学の共同。**17 頭（6〜24 か月、ミックス 8 頭ほか 8 犬種）・30 セッション・合計約 2 時間 5 分**、研究室で録音（WAV、48 kHz）。声 1 回ごとに **開始・終了時刻と種類** が付く: うなり（Growl）・**くんくん（Whine）**・吠え／キャン（Bark/yelp）・うめき（Moan）・**息（Pant）**・咳／ウーフ（Cough/woof）・遠吠え（Howl）・ぶつぶつ（Grunt）・その他・くしゃみ・身震い・人の声。注釈は 2 層（初回と専門家の修正後）。気持ちのラベルは無いが **場面が「遊び」に固定されている**ので、「遊びのくんくん・うなり・吠え」の本物がまとめて手に入る。これまで CC0 の 5 本（くんくん 1 本・うなり 1 本・息 1 本）しか無かった「吠え以外の犬の声」が、同じ録音条件で数十〜数百回ぶんになる見込み（表 2 の件数は PDF から読めなかった。Readme と注釈で分かる）。ファイル: セッション音声 `03 Play session recordings.zip` **約 377 MB**（Actions で落とせる大きさ）、注釈 `04 Annotations.zip` 123 KB（Raven のタブ区切りと Praat TextGrid）、`05 Metadata.csv`。生録音 43.4 GB と動画は要らない。ログイン・申請は不要（Open）。注意: 遊びの場面だけなので「警戒・威嚇・さみしい」の正解としては使えない（うなりは遊びのうなり、くんくんは遊びの中のくんくん）。使い方は下の「次の一手」。
- **CREMD（4 感情、351 頭）は 2026-11-23 時点でまだ未公開**（arXiv 2602.15349 のまま）。
- **Mendeley Data「A Real World Dataset of Canine Emotions Using Video and Audio」（2026-09、v2、インド Nitte 大学）**: 約 127 本の動画＋音声、Happy / Sad / Angry / Relaxed の 4 ラベル。ただし **CC BY-NC-ND 4.0**（非営利・改変不可）で製品には使えず、ラベルは「クラスタリングで付けた」と説明されている（人が見て付けた正解ではない）ので、検証の基準としても弱い。見送り。
- Zenodo に「The Complete Map of Dog Bark Meanings」（2026-08、CC BY）という記録があるが、**PDF 1 本だけの論考で音声もデータも無い**。参考にしない。
- 結論は変わらず: **気持ちラベル付きで商用可の公開データは無い**。正解は本アプリで飼い主に教えてもらって集める。ただし「吠え以外の犬の声（くんくん・うなり・息）」の本物は Dog play pant で大きく増やせる。

## 結論（先に）

- **商用（アフィリエイト・クラファン導線あり）で安全に使えるのは CC0 / CC BY の素材だけ**。CC BY-NC（非営利限定）の ESC-50 / UrbanSound8K / DogSpeak は、**判定ルールの検証（的中率を測る）には使えるが、製品に組み込む学習データにはしない**方針が無難。
- 「気持ち（文脈）ラベル付き」で公開されている犬の鳴き声データは**ほとんど無い**。研究用はメールで申請（INAOE の 74 頭データ）か未公開（CREMD）。→ 6つの気持ちの正解データは、**結局うちのアプリで飼い主に教えてもらって集めるのが本筋**（フェーズ2の匿名化特徴量収集）。
- まず手を付けるなら **FSD50K の CC0 クリップ**（Freesound 由来、ライセンスがクリップ単位で明記、Dog/Bark などのクラスあり）と、**Internet Archive 由来の CC0 効果音**（少量だが即使える）。

## 一覧

| データセット | 犬の中身 | 気持ち／文脈ラベル | ライセンス | 入手 | 使い方の案 |
|---|---|---|---|---|---|
| **FSD50K**（Freesound Dataset 50k, Zenodo 4060432） | 200 クラス（AudioSet 準拠）の一部に Dog / Bark 系。51,197 クリップ・108 時間（全体） | なし（音の種類のみ） | 集合体は CC BY。**クリップ単位**: CC0 19,873・CC BY 23,506・CC BY-NC 6,041・Sampling+ 1,777（**2026-12-03 の run 46940601142 で metadata zip から確認、一致**） | Zenodo から直接 DL（アカウント不要、数十 GB） | **2026-12-03 に件数を確認**: 犬系クラスは vocabulary 200 のうち **Dog・Bark・Growling の 3 つだけ**（Bow-wow／Howl／Whimper／Yip は無い）。Dog が付くクリップ **930 本**（dev 752・eval 178）のうち **CC0 241・CC BY 280＝商用可 521 本**、CC BY-NC 387・Sampling+ 22。Bark は 536（CC0 131・CC BY 115）、Growling は 123（CC0 54・CC BY 51。猫等も含む）。ID は `lab-yamnet` の `out/fsd50k-dogs.json`。音声は zip が大きすぎて Actions では抜けない（下の次の一手 2） |
| **ESC-50** | クラス「dog」40 本（5 秒）。他 49 クラスは「犬以外」の材料に | なし | 全体 **CC BY-NC 3.0**（クリップは CC0 / CC BY / CC BY-NC / Sampling+ 混在、一覧あり） | GitHub から直接 DL（600 MB） | 検証専用（NC）。犬以外 1,960 本は誤検出テストに便利 |
| **UrbanSound8K** | クラス「dog_bark」約 1,000 本（4 秒以下） | なし | **CC BY-NC 3.0**（by-nc） | 公式サイトでフォーム入力が必要 → **社長の判断** | 検証専用（NC）。入手にフォームが要るので後回し |
| **DogSpeak**（ArlingtonCL2、HF にミラー） | 77,202 吠え列・156 頭・5 犬種（チワワ・シェパード・ハスキー・ピットブル・柴） | なし（犬種・性別・個体 ID のみ） | **CC BY-NC-SA 4.0** | Hugging Face（DL 自体は可。規約同意が要るか未確認） | 犬種によるピッチの違いを見るのに良い。製品組み込みは不可（NC-SA） |
| **pet-decoder-audio-fixtures**（HF） | 5 本: 大型犬の吠え・小型犬の吠え・くんくん・遊びのうなり・息 | 行動の説明あり（遊び／苦しい等） | **CC0 1.0**（Internet Archive「Red Library: Animals Dogs」由来） | 即 DL 可 | テスト用 fixtures に追加して「本物の犬」の最初の数件に（**→ 2026-11-03 から `lab-yamnet` で使用中**） |
| **Dog play pant**（Zenodo 18972388、2026-03。**2026-11-23 追加**） | 17 頭・30 セッション・約 2 時間 5 分。遊びの場面の うなり／くんくん／吠え／うめき／息／遠吠え／ぶつぶつ など 12 種類を声 1 回ごとに時刻つきで注釈（2 層） | **なし**（声の種類のみ。場面は全部「犬と人の遊び」） | **CC BY-NC 4.0 扱い**（記録ページは CC BY 4.0 表記、Readme は CC BY-NC 4.0 → 安全側。Open、ログイン不要。**検証専用**） | Zenodo から直接 DL。セッション音声 zip 約 377 MB・注釈 123 KB（生録音 43 GB は不要） | **2026-11-24 の実数**: うなり 179・吠え 72・息 1,400・くんくん 10・人の声 621（1 層目）。**2 層目（専門家の修正後、11-25）: うなり 198・吠え／キャン 48・息 1,294・くんくん 13**（(b) はこちらを正に）。うなり・吠え・息は分布で見られる（lvlDrop・MFCC c3・犬らしさ）。くんくん は 10 回なので傾向だけ。人の声 621 回は「犬と遊んでいる人の声」を YAMNet がどれだけ落とすかの材料 |
| Mendeley「A Real World Dataset of Canine Emotions Using Video and Audio」（2026-09。**2026-11-23 確認**） | 約 127 本（動画＋音声） | Happy / Sad / Angry / Relaxed（クラスタリングで付与） | **CC BY-NC-ND 4.0** | Mendeley Data | 使わない（NC-ND、ラベルが人手でない） |
| **AudioSet**（Google） | Dog / Bark / Howl / Growling / Whimper (dog) など 7 クラス、数千本分の YouTube 区間 | なし | ラベルは CC BY 4.0。**音声そのものは配布されない**（YouTube ID だけ） | DL は YouTube から各自 → 規約上グレー | 使わない。YAMNet がこれで学習済みなので、間接的に恩恵は受けている |
| INAOE（メキシコ）74 頭データ（Pérez-Espinosa ら） | 16,789 区間・22,491 秒、チワワ・プードル・シュナウザー中心 | **14 文脈**（見知らぬ人に吠える・飼い主への攻撃・遊び・飼い主の帰宅・正／負の鳴き等） | 不明（論文では「メールで申請」） | 研究者宛てメール → **社長の判断**（外部とのやりとり） | 6 文脈 → うちの 6 つの気持ちに対応づけて的中率を測れる唯一の候補。欲しい |
| CREMD（2026, arXiv 2602.15349） | 351 頭・923 クリップ（動画） | 4 感情（happy / angry / fearful / neutral） | 未公開（採択後に研究目的で、商用禁止の同意が条件） | まだ無い | 待ち。公開されたら検証に |
| Pongrácz / Molnár（ムーディ犬の 6 文脈） | 判定ルールの元論文のデータ | 6 文脈 | 非公開 | — | 論文の数値（ピッチ・間隔）だけ参照。これが現在のルール |

## 次の一手（自動作業でやれること）

1. **pet-decoder-audio-fixtures（CC0, 5 本）を `tests/fixtures/real/` に入れ、YAMNet 試作と本体アプリの判定を通す**。初めての「本物の犬」。accuracy.md に 5 件として記録（的中率としては少なすぎるので参考値）。
2. FSD50K は巨大なので、**メタデータ（`dev.csv` / `vocabulary.csv`）だけ落として** Dog / Bark 系で CC0 のクリップ ID と件数を数える。音声は必要な数十本だけ Freesound から個別に（Freesound 本体の API はアカウントが要るので、Zenodo の zip から該当ファイルだけ抜く）。 **→ 2026-12-03: コードを入れた**（`tests/lab/fsd50k.mjs`・`fsd50k-check.mjs`、`fetch-data.mjs` が ground truth zip と metadata zip だけ落とす。ライセンスはクリップ単位で metadata zip の `*clips_info*.json` に URL で入っているはずなので、CC0／CC BY／CC BY-NC／Sampling+ に分けて、犬系クラスごと・「犬系のどれか」の件数と CC0 の ID を `lab-yamnet` の Summary に出す）。音声の zip は dev が 6 分割で約 24 GB・eval 約 5 GB なので「zip から該当ファイルだけ抜く」は Actions では無理（ランナーのディスク 14 GB）。CC0 の本物を手に入れる道は Freesound の個別ダウンロード（アカウントが要る → 社長の判断）か、別の小さい CC0 集合。まず件数を見てから。**→ 同夜の run 46940601142 で出た**: ファイル名・中身の形は推定どおり（`FSD50K.ground_truth/dev.csv` 40,966 行・`eval.csv` 10,231 行・`vocabulary.csv` 200 クラス、`FSD50K.metadata/dev_clips_info_FSD50K.json` 22.5 MB の `{ "<fname>": { title, description, tags, license, uploader } }`。ground truth zip 0.3 MB・metadata zip 6.7 MB）。**犬系は Dog・Bark・Growling の 3 クラスだけ**で、Dog 930 本のうち **CC0 241・CC BY 280（商用可 521 本）**、Bark 536（CC0 131・CC BY 115）、Growling 123（CC0 54・CC BY 51）。CC0 だけでも ESC-50 の 40 本の 6 倍の吠えが「製品に入れてよい」素材として在庫にある。ただし FSD50K は Freesound の投稿（録音条件も長さもばらばら、0.3〜30 秒）で、気持ちのラベルは無い。使い道は (1) YAMNet しきい値・本体の検出器の確認を NC ではなく商用可の素材でやり直す、(2) 将来の学習データの吠えの側。取り方は Freesound の個別ダウンロード（**アカウント要 → 社長の判断**。1 本ずつ手で落とすなら ID の一覧を渡す）か、Zenodo の `FSD50K.eval_audio.zip`（eval だけで約 5 GB・分割 2 つ。CC0 の犬 86 本。Actions のディスク 14 GB にぎりぎり入るが、1 回 5 GB の取得を毎晩はやらない → やるなら 1 度だけ落として CC0 の犬だけ `tests/lab/data/` に残す形。これはお金もアカウントも要らないので自動でやれる候補）。 **→ 2026-12-05: 落とす前の見積もりとして、`fsd50k-check.mjs` が Zenodo の記録 JSON のファイル一覧（名前・大きさ、eval 音声 zip が分割 `.z01` + `.zip` か 1 本か、合計）とランナーの空きディスクを `lab-yamnet` の Summary に出すようにした（数 KB の取得だけ）。翌夜の run の数字で「落とす＋展開に eval 系の合計の約 2 倍」が入るかを見てから決める。**
3. ESC-50 の「dog」40 本と「犬以外」をいくつか使って、**YAMNet の犬らしさのしきい値（いま仮に 0.3）**を決める。これは検証利用なので NC でも問題なし。（**→ 1・3 は 2026-11-03 に完了**。2 の FSD50K は Dog play pant の方が先）
4. **（2026-11-23 追加）Dog play pant（Readme は CC BY-NC → 検証専用）を `lab-yamnet` に足す**。順番は小さく: (a) `fetch-data.mjs` に Zenodo の `04 Annotations.zip`（123 KB）と `05 Metadata.csv` だけ先に落として、声の種類ごとの件数・長さを Summary に出す（音声はまだ落とさない）**→ 2026-11-24 にコードを入れ、Actions の run 45243790948 で注釈が落ちた**（`tests/lab/playpant.mjs`・`playpant-check.mjs`、ワークフローに 1 step。Zenodo は記録ページの `?download=1` だと Actions から 403、**API の `/api/records/18972388/files/<name>/content` ＋ User-Agent 付きなら取れる**）。分かったこと: 注釈 zip は 97 ファイル（macOS の `__MACOSX/`・`.DS_Store` 込み）、Raven の表は `04 Annotations/FirstLayer/P-13-S-P_3.Table.1.selections.txt` のような名前で 30 枚・**合計 2,962 回**、時刻列は `Begin Time (s)` / `End Time (s)`、種類は **`Annotation` 列に A〜L の記号**。凡例は zip の外の `06 Readme.txt`（run 45250645427 で取得）: A Growl／B Whine／C Bark・yelp／D Moan／E Pant／F Cough・woof／G Howl／H Grunts／I Other／J Sneeze／K Shake／L Human vocalizations。**件数（1 層目）: 息 1,400・人の声 621・ぶつぶつ 344・その他 238・うなり 179・吠え／キャン 72・くしゃみ 52・うめき 22・身震い 17・くんくん 10・咳 6・遠吠え 0**（詳しい表は `docs/accuracy.md` 2026-11-24）。**11-23 の「くんくん が数十〜数百回」は外れ（10 回）**。使えるのは うなり 179・吠え 72・息 1,400 と、思わぬ収穫の「犬と遊んでいる人の声」621 回（犬以外の誤検出の材料）。2 層目は Praat から書き出した `SecondLayer/P-04-S-P_1.Table`（tmin／tier／text／tmax）で、読めるように直した（次の run で件数）。Metadata.csv は `;` 区切り 30 行: **48 kHz 30/30、16 bit 29・32 bit 1、モノラル 27・ステレオ 3、PCM**、犬 17 頭、合計 124.7 分、場面は全部 Dog-human social play、注釈あり 30/30 → (b) `03 Play session recordings.zip`（約 377 MB、Actions のランナーなら 1〜2 分）を落とし、注釈の時刻で **くんくん（Whine）・うなり（Growl）・息（Pant）・吠え（Bark/yelp）** の声を切り出して、`features-check.mjs` の lvlDrop・MFCC の表と `yamnet-check.mjs` の犬らしさの表に **「Dog play pant」の行を種類ごとに足す**（いまの CC0 5 本は 1 本ずつだったのが分布になる）→ (c) 結果を `docs/accuracy.md` に記録。表・数字をリポジトリに書くのは問題なし（出典を書く。NC でも ESC-50 と同じ「検証に使って数字を書く」範囲）。音声は `tests/lab/data/` に落とすだけでリポジトリにも製品にも入れない（方針どおり）。48 kHz なので MFCC は 16 kHz に落としてから（2026-11-20 の方針どおり）。**2026-11-25: (b) の 1 歩目を入れた**＝`fetch-data.mjs` が `PLAYPANT_AUDIO=1` のとき音声 zip（377 MB）をファイルに流し込んで落とし、`playpant-check.mjs` が WAV 30 本の一覧（長さ・形式・注釈との対応。1 本ずつ展開して捨てる）を Summary に出す。2 層目（calls 2,055）も読めた。次は切り出し（2 層目を正に、種類ごとに上限 20 本くらい、`features-check.mjs`・`yamnet-check.mjs` に「Dog play pant」の行）。 **2026-11-26: (b) の 2 歩目を入れた**＝`playpant-check.mjs` が 2 層目の時刻で塊（本体 mic.js と同じ区切り、違う種類が混ざれば捨てる）を 1 種類 20 本までセッション順に切り出して `data/playpant/clips/<種類>/` に置き、`features-check.mjs` が種類ごとの lvlDrop・MFCC の表を出す（ESC-50・CC0 の表とは別）。`yamnet-check.mjs` の犬らしさの行は次（本数で時間が伸びる）。結果は `docs/accuracy.md` 2026-11-26 の「見るところ」を run で確かめてから。**2026-11-27〜12-01**: ピーク dBFS と「拾えなかった理由」の列、混ざり の行（犬の声同士 20 本・人の声入り 5 本、中身の組み合わせごとに配分）、「前を足して最低 2 秒」にした塊を YAMNet に通す犬らしさの表、と 1 晩 1 つずつ足した（結果はそれぞれ `docs/accuracy.md` の同日）。**→ 2026-12-02: (c) 完了**＝11-26〜12-01 に散っていた数字を **`docs/accuracy.md` 2026-12-02 の「種類ごとの 1 つの表」**（本数・本体の検出率・拾えなかった理由・ピーク dBFS・lvlDrop・長さ・f0・cent・MFCC c3・YAMNet の犬らしさ）と結論 6 つにまとめた。**(a)〜(c) はこれで全部閉じた**。要点: 本体の検出器は小さい声（くんくん −49 dBFS、人の声 −47）を落とす／lvlDrop は くんくん の印にならない（遊びの混ざった塊で 4.7 dB）／MFCC c3 は「吠えかそれ以外か」だけ／YAMNet は人の声 19/20 を落とし吠え 13/13・犬同士の混ざり 19/20 を残す（くんくん 6/7・息 10/20 は落ちる）／うなり の f0 は上限に貼り付く。

## 社長の判断が要るもの（やっていない）

- UrbanSound8K のダウンロードフォーム入力（氏名・所属・メール）。
- INAOE の研究者への問い合わせメール（外部とのやりとり・名乗りが必要）。
- Kaggle 上のデータセット（アカウント作成と規約同意が必要）。

## 出典

- FSD50K: https://zenodo.org/records/4060432 、 https://fsannotator.upf.edu/fsd/release/FSD50K/
- ESC-50 ライセンス: https://github.com/karoldvl/ESC-50/blob/master/LICENSE
- UrbanSound8K（soundata の記述）: https://soundata.readthedocs.io/en/stable/_modules/soundata/datasets/urbansound8k.html
- DogSpeak: https://huggingface.co/datasets/mkkimgnu/DogSpeak_Dataset/blob/main/README.md
- pet-decoder-audio-fixtures: https://huggingface.co/datasets/petdecoder/pet-decoder-audio-fixtures/blob/main/README.md
- INAOE 74 頭データ（Towards Dog Bark Decoding, 2024）: https://arxiv.org/pdf/2404.18739
- CREMD: https://arxiv.org/html/2602.15349v1
- Dog play pant（Zenodo。記録ページは CC BY 4.0、Readme は CC BY-NC 4.0）: https://zenodo.org/records/18972388 、データ記述の論文（bioRxiv 2026）: https://www.biorxiv.org/content/10.64898/2026.04.20.719471v1
- Mendeley「A Real World Dataset of Canine Emotions Using Video and Audio」（CC BY-NC-ND 4.0）: https://data.mendeley.com/datasets/5g5hg9hrkv/2
- YAMNet クラス表: https://raw.githubusercontent.com/tensorflow/models/master/research/audioset/yamnet/yamnet_class_map.csv
