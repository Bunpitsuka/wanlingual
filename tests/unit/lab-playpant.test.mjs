// Dog play pant の注釈読み（zip → Raven の表 → 種類ごとの件数・長さ）の単体テスト（ネット不要。2026-11-24）
// fixtures/playpant-annotations.zip は Python の zipfile で作った合成の表（本物のデータは入れていない。deflate と store の両方、
// 2 層のフォルダ、TextGrid・README・macOS のごみ（__MACOSX/ と .DS_Store）入り。本物の zip の形は run 45243790948 の Summary に合わせた）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYPANT, playpantUrl, ZENODO_HEADERS, callJa, decodeLabel, CODE_LABEL, unzip, zipIndex, zipExtract, isJunk, pickRavenFiles, pickNoteFiles, parseRavenTable, callTypeReport, metadataNote, htmlToText, recordNote, stemOf, audioListReport, pickClips, clipPlanReport, CLIP_TYPES, clipFileName, clipIndex, clipIndexMap, apportion, widenClip } from '../lab/playpant.mjs';
import { wavHeader, readWav } from '../lab/wav.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const zipBuf = fs.readFileSync(path.join(here, '../fixtures/playpant-annotations.zip'));
// fixtures/playpant-audio.zip（2026-11-25）: 合成の WAV 3 本（16 bit mono store・32 bit float EXTENSIBLE deflate・壊れた 40 バイト）＋ macOS のごみ＋ notes.txt。本物の音声は入れていない
const audioBuf = fs.readFileSync(path.join(here, '../fixtures/playpant-audio.zip'));
const T1 = '04 Annotations/FirstLayer/S01_dog1.Table.1.selections.txt', T2 = '04 Annotations/FirstLayer/S02_dog2.Table.1.selections.txt', T3 = '04 Annotations/SecondLayer/S01_dog1.Table';

test('Zenodo の URL: 空白入りのファイル名をエンコードし、既定は API の /content、api:false で記録ページの ?download=1', () => {
  assert.equal(playpantUrl(PLAYPANT.files.annotations), 'https://zenodo.org/api/records/18972388/files/04%20Annotations.zip/content');
  assert.equal(playpantUrl(PLAYPANT.files.annotations, { api: false }), 'https://zenodo.org/records/18972388/files/04%20Annotations.zip?download=1');
  assert.equal(PLAYPANT.license, 'CC BY-NC 4.0 扱い', 'Readme が CC BY-NC（run 45254846743）なので安全側');
  assert.match(PLAYPANT.licenseNote, /検証専用/);
  assert.match(ZENODO_HEADERS['User-Agent'], /wanlingual-lab/);
});

test('unzip: store と deflate の両方を展開し、ディレクトリ項目は含めない。中身が元のテキストと一致する', () => {
  const entries = unzip(zipBuf);
  assert.equal(entries.length, 8, 'ディレクトリ項目 1 つを除いた 8 ファイル');
  const t1 = entries.find(e => e.name === T1).data.toString('utf8');
  assert.match(t1, /^Selection\tView\tChannel\tBegin Time \(s\)\tEnd Time \(s\)/);
  assert.match(t1, /5\tSpectrogram 1\t1\t4\.000\t4\.860\t100\t3000\tPant/);
  assert.equal(entries.find(e => e.name.endsWith('TextGrid')).data.toString('utf8'), 'File type = "ooTextFile"\nObject class = "TextGrid"\n');
  assert.throws(() => unzip(Buffer.from('not a zip')), /終端レコード/);
  // zipIndex + zipExtract（1 件ずつ）は unzip と同じ中身
  const idx = zipIndex(zipBuf);
  assert.deepEqual(idx.map(e => e.name), entries.map(e => e.name));
  assert.ok(idx.every(e => typeof e.csize === 'number' && typeof e.usize === 'number' && typeof e.lh === 'number'));
  assert.ok(idx.some(e => e.method === 0) && idx.some(e => e.method === 8), 'store と deflate の両方');
  assert.equal(zipExtract(zipBuf, idx.find(e => e.name === T1)).toString('utf8'), t1);
});

test('wavHeader: fmt・ch・sr・bits・秒を読み、EXTENSIBLE（0xFFFE）は SubFormat から float を見分ける。readWav は Buffer も受ける', () => {
  const idx = zipIndex(audioBuf);
  const w1 = wavHeader(zipExtract(audioBuf, idx.find(e => e.name.endsWith('P-01-S-P_1.wav'))));
  assert.deepEqual([w1.sr, w1.ch, w1.bits, w1.fmt, +w1.seconds.toFixed(3)], [48000, 1, 16, 1, 0.1]);
  const w2 = wavHeader(zipExtract(audioBuf, idx.find(e => e.name.endsWith('P-02-S-P_1.wav'))));
  assert.deepEqual([w2.sr, w2.ch, w2.bits, w2.fmt, +w2.seconds.toFixed(3)], [48000, 2, 32, 3, 0.05], 'EXTENSIBLE の float を 3 に');
  const x2 = readWav(zipExtract(audioBuf, idx.find(e => e.name.endsWith('P-02-S-P_1.wav'))));
  assert.equal(x2.sr, 48000);
  assert.equal(x2.x.length, 2400);
  assert.ok(Math.abs(Math.max(...x2.x) - 0.5) < 0.01, 'float として読めば振幅 0.5（Int32 と読むと 0 近くになる）');
  const fx = readWav(path.join(here, '../fixtures/bark4.wav'));
  assert.ok(fx.x.length > 0 && fx.sr > 0, '従来どおりパスでも読める');
  assert.throws(() => wavHeader(zipExtract(audioBuf, idx.find(e => e.name.endsWith('P-02-S-P_2.wav'))), 'x'), /no data chunk: x/);
  assert.throws(() => wavHeader(Buffer.from('xxxx')), /not RIFF/);
});

test('stemOf / audioListReport: 注釈と音声を幹で結び、WAV ごとの長さ・形式・層ごとの声の数、形式の内訳、結べない WAV を出す', () => {
  assert.equal(stemOf('04 Annotations/FirstLayer/P-01-S-P_1.Table.1.selections.txt'), 'P-01-S-P_1');
  assert.equal(stemOf('04 Annotations/SecondLayer/P-04-S-P_1.Table'), 'P-04-S-P_1');
  assert.equal(stemOf('03 Play session recordings/P-01/P-01-S-P_1.wav'), 'P-01-S-P_1');
  assert.equal(stemOf('P-13-S-P_3.TextGrid'), 'P-13-S-P_3');
  const wavs = [
    { name: '03 Play session recordings/P-02/P-02-S-P_1.wav', csize: 1e6, usize: 2e6, sr: 48000, ch: 2, bits: 32, fmt: 3, seconds: 90 },
    { name: '03 Play session recordings/P-01/P-01-S-P_1.wav', csize: 3e6, usize: 4e6, sr: 48000, ch: 1, bits: 16, fmt: 1, seconds: 30 },
  ];
  const tables = [
    { name: '04 Annotations/FirstLayer/P-01-S-P_1.Table.1.selections.txt', rows: [{ dur: 0.1, label: 'A' }, { dur: 0.2, label: 'C' }] },
    { name: '04 Annotations/SecondLayer/P-01-S-P_1.Table', rows: [{ dur: 0.1, label: 'Growl', tier: 'calls' }, { dur: 0.5, label: 'talk', tier: 'noise' }] },
  ];
  const md = audioListReport(wavs, tables);
  assert.match(md, /^### 音声 zip（03 Play session recordings\.zip）の WAV 2 本、合計 2\.0 分（zip 4\.0 MB → 展開 6\.0 MB）/);
  assert.match(md, /形式の内訳: 48000 Hz・2 ch・32 bit float 1／48000 Hz・1 ch・16 bit 1/);
  assert.match(md, /結べた WAV: 1\/2（結べない: P-02-S-P_1\.wav）/);
  assert.match(md, /\| WAV \| 長さ \| 形式 \| 展開後 MB \| FirstLayer の声 \| SecondLayer の声 \|/);
  assert.match(md, /\| P-01-S-P_1\.wav \| 0\.5 分 \| 48000 Hz・1 ch・16 bit \| 4\.0 \| 2 \| 1 \|/, '2 層目は calls の tier だけ数える');
  assert.match(md, /\| P-02-S-P_1\.wav \| 1\.5 分 \| 48000 Hz・2 ch・32 bit \| 2\.0 \| 0 \| 0 \|/);
  assert.ok(md.lastIndexOf('| P-01-S-P_1.wav') < md.lastIndexOf('| P-02-S-P_1.wav'), '表は名前順');
  assert.equal(audioListReport([]), '');
  assert.doesNotMatch(audioListReport(wavs), /結べた WAV/, '注釈が無ければ対応の行は出さない');
});

test('isJunk / pickRavenFiles / pickNoteFiles: macOS のごみを外し、表は .txt と .Table（TextGrid・README は外す）、README は凡例の候補として拾う', () => {
  const entries = unzip(zipBuf);
  assert.deepEqual(entries.filter(e => isJunk(e.name)).map(e => e.name).sort(), ['04 Annotations/.DS_Store', '__MACOSX/04 Annotations/._.DS_Store', '__MACOSX/04 Annotations/FirstLayer/._S01_dog1.Table.1.selections.txt']);
  assert.deepEqual(pickRavenFiles(entries).map(e => e.name), [T1, T2, T3]);
  assert.deepEqual(pickNoteFiles(entries).map(e => e.name), ['04 Annotations/README.txt']);
  assert.deepEqual(pickNoteFiles(entries, { maxBytes: 10 }), [], '大きいものは読まない');
});

test('parseRavenTable: Begin/End Time（Raven）と tmin/tmax（Praat）と種類の列を名前で見つけ、CRLF・BOM・数字でない行も扱う', () => {
  const entries = unzip(zipBuf);
  const a = parseRavenTable(entries.find(e => e.name === T1).data.toString('utf8'));
  assert.equal(a.header[a.labelCol], 'Call type');
  assert.equal(a.rows.length, 5, '時刻が x の行は飛ばす');
  assert.equal(a.skipped, 1);
  assert.deepEqual(a.rows.map(r => r.label), ['Bark', 'Whine', 'Growl', 'Whine', 'Pant']);
  assert.ok(Math.abs(a.rows[0].dur - 0.12) < 1e-9);
  const b = parseRavenTable(entries.find(e => e.name === T2).data.toString('utf8'));
  assert.equal(b.header[0], 'Selection', 'BOM を外す');
  assert.equal(b.header[b.labelCol], 'Annotation');
  assert.equal(b.rows.length, 3);
  assert.deepEqual(b.rows.map(r => r.label), ['C', 'B', 'L'], '記号はそのまま持つ（表示で直す）');
  // 2 層目（Praat から書き出した表）: tmin / tier / text / tmax
  const p = parseRavenTable(entries.find(e => e.name === T3).data.toString('utf8'));
  assert.equal(p.header[p.labelCol], 'text');
  assert.deepEqual(p.rows.map(r => [r.label, r.tier]), [['C', 'calls'], ['B', 'calls'], ['A', 'calls'], ['play starts', 'comments']]);
  assert.ok(Math.abs(p.rows[2].dur - 0.4) < 1e-9);
  // 標準列以外で文字が入っている列を種類として拾う（名前にヒントが無い場合）
  const c = parseRavenTable('Selection\tBegin Time (s)\tEnd Time (s)\tNotes\n1\t0\t0.1\tGrowl\n2\t1\t1.2\tWhine\n');
  assert.equal(c.header[c.labelCol], 'Notes');
  assert.deepEqual(c.rows.map(r => r.label), ['Growl', 'Whine']);
  // 時刻の列が無ければ rows は空、header は残る（Summary にヘッダを出して次の夜に直す）
  const d = parseRavenTable('onset\toffset\tlabel\n0\t1\tBark\n');
  assert.equal(d.rows.length, 0);
  assert.equal(d.beginCol, -1);
  assert.deepEqual(d.header, ['onset', 'offset', 'label']);
  assert.deepEqual(parseRavenTable('').rows, []);
});

test('decodeLabel / callJa: 記号 A〜L は Readme の凡例で種類に直し、表記ゆれ（Bark/yelp、Whine、Human speech）を日本語にし、知らないものは原文のまま', () => {
  assert.equal(Object.keys(CODE_LABEL).join(''), 'ABCDEFGHIJKL');
  assert.equal(decodeLabel('A'), 'Growl');
  assert.equal(decodeLabel('e'), 'Pant');
  assert.equal(decodeLabel('Growl'), 'Growl');
  assert.equal(decodeLabel('AB'), 'AB', '2 文字は記号ではない');
  assert.equal(callJa('A'), 'うなり');
  assert.equal(callJa('B'), 'くんくん');
  assert.equal(callJa('C'), '吠え／キャン');
  assert.equal(callJa('E'), '息');
  assert.equal(callJa('H'), 'ぶつぶつ');
  assert.equal(callJa('L'), '人の声');
  assert.equal(callJa('Bark/yelp'), '吠え／キャン');
  assert.equal(callJa('whine'), 'くんくん');
  assert.equal(callJa('Growl'), 'うなり');
  assert.equal(callJa('Pant'), '息');
  assert.equal(callJa('Human speech'), '人の声');
  assert.equal(callJa(''), '（空）');
});

test('callTypeReport: 層（表の親フォルダ）ごとに種類別の件数・中央値・25–75%・最長・合計、本体の境目との比較、読めない表のヘッダ', () => {
  const entries = unzip(zipBuf);
  const tables = pickRavenFiles(entries).map(e => ({ name: e.name, ...parseRavenTable(e.data.toString('utf8')) }));
  const md = callTypeReport(tables);
  assert.match(md, /表 3 枚、層: 04 Annotations\/FirstLayer・04 Annotations\/SecondLayer/);
  assert.match(md, /### 04 Annotations\/FirstLayer（2 枚、8 回。種類の列: Call type・Annotation）/);
  assert.match(md, /\| Whine \| Whine \| くんくん \| 2 \| 90 ms \| 85–90 ms \| 90 ms \| 0\.2 秒 \|/);
  assert.match(md, /\| Pant \| Pant \| 息 \| 1 \| 860 ms \|/);
  assert.match(md, /\| L \| Human vocalizations \| 人の声 \| 1 \| 300 ms \|/, '記号は種類に直して並べる');
  assert.match(md, /「長い ≥710ms」に入る回 1\/8、「短い ≤590ms」 7\/8。時刻が読めず飛ばした行 1/);
  // 2 層目: tier が calls の行だけ数え、comments は件数だけ添える
  assert.match(md, /### 04 Annotations\/SecondLayer（1 枚、3 回。種類の列: text。tier: calls 3・comments 1（数えたのは calls））/);
  assert.match(md, /\| A \| Growl \| うなり \| 1 \| 400 ms \|/);
  assert.doesNotMatch(md, /play starts/);
  assert.doesNotMatch(md, /見つからなかった表/);
  // 時刻の列が読めない表が混ざれば、そのヘッダを出す
  const md2 = callTypeReport([...tables, { name: 'Round3/x.txt', ...parseRavenTable('onset\toffset\tlabel\n0\t1\tBark\n') }]);
  assert.match(md2, /見つからなかった表 1 枚\*\*。ヘッダ行（先頭 1 枚）: `onset \| offset \| label`/);
  assert.equal(callTypeReport([]), '');
});

test('metadataNote: `;` 区切りも読み、列名・行数と「値の種類が少ない列」の内訳、犬の数、合計の長さ。人の名前になり得る列は出さない', () => {
  const csv = '﻿Audio_file;ID_dog;Dog_name;Sample_rate-hz;Channels;Context;Total_duration-s;Annotator\n'
    + 'a.wav;D1;Rex;48000;1;play;120;AB\nb.wav;D1;Rex;48000;1;play;60;AB\nc.wav;D2;Max;48000;2;play;60;CD\n';
  const s = metadataNote(csv);
  assert.match(s, /^- Metadata\.csv: 3 行（区切り `;`）、列: Audio_file、ID_dog、Dog_name、Sample_rate-hz、Channels、Context、Total_duration-s、Annotator\n/);
  assert.match(s, /Sample_rate-hz: 48000 3／Channels: 1 2・2 1／Context: play 3/);
  assert.doesNotMatch(s, /Rex|AB|CD/, '犬の名前・注釈者は出さない');
  assert.match(s, /犬の数: 2/);
  assert.match(s, /合計の長さ: 4\.0 分/);
  assert.equal(metadataNote('Session,Dog,Breed\nS01,d1,mix\n'), '- Metadata.csv: 1 行（区切り `,`）、列: Session、Dog、Breed\n  - 値の種類が少ない列: Dog: d1 1／Breed: mix 1\n');
  assert.equal(metadataNote(''), '');
});

test('htmlToText / recordNote: Zenodo の説明文のタグを外し、ファイル一覧と説明文を折りたたみで出す。壊れた JSON なら空', () => {
  assert.equal(htmlToText('<p>Codes:</p><ul><li>A &amp; B = <b>Bark</b></li><li>C = Whine</li></ul>'), 'Codes:\n- A & B = Bark\n- C = Whine');
  const rec = { files: [{ key: '04 Annotations.zip', size: 123456 }, { key: '03 Play session recordings.zip', size: 377e6 }], metadata: { description: '<p>Vocalization codes: A = Growl</p>' } };
  const s = recordNote(rec);
  assert.doesNotMatch(s, /ライセンス欄/, 'ライセンスの項目が無ければ出さない');
  assert.match(s, /ファイル一覧: 04 Annotations\.zip（123 KB）、03 Play session recordings\.zip（377 MB）/);
  // ライセンス欄（旧 API の metadata.license.id と InvenioRDM の metadata.rights[]）は Readme の CC BY-NC と食い違うので出す
  const s2 = recordNote({ metadata: { license: { id: 'cc-by-4.0' }, rights: [{ id: 'cc-by-4.0', title: { en: 'Creative Commons Attribution 4.0 International' } }] } });
  assert.match(s2, /^- Zenodo の記録のライセンス欄: cc-by-4\.0（Zenodo の記録ページの表記は CC BY 4\.0、データ内の 06 Readme\.txt は CC BY-NC 4\.0/);
  assert.match(s, /<details><summary>Zenodo の説明文（記号の凡例を探す。\d+ 文字）<\/summary>\n\n```\nVocalization codes: A = Growl\n```/);
  assert.equal(recordNote('{not json'), '');
  assert.equal(recordNote(JSON.stringify(rec)).length, s.length, '文字列の JSON も同じ');
});

test('pickClips / clipPlanReport（2026-11-26）: 2 層目の calls を 0.7 秒で塊にし、混ざった塊は捨て、種類ごとにセッション順に 1 本ずつ、2 回以上の塊を先に取る', () => {
  const T = (name, rows) => ({ name, rows });
  const tables = [
    // 1 層目（使わない層）: ここにしか無い声は選ばれない
    T('04 Annotations/FirstLayer/P-01-S-P_1.Table.1.selections.txt', [{ begin: 0.5, end: 0.6, label: 'A' }]),
    // 2 層目 P-01: うなり 3 回の塊（0.5〜1.7、間 0.3〜0.4）→ 1 塊 3 回。吠え 1 回（5.0）。くんくん と 吠え が 0.2 秒差 → 混ざって捨てる。
    // noise の tier は人の声（L）だけ拾い、"traffic" は拾わない。10.0 の人の声は 1 回の塊
    T('04 Annotations/SecondLayer/P-01-S-P_1.Table', [
      { begin: 0.5, end: 0.7, label: 'A', tier: 'calls' }, { begin: 1.0, end: 1.2, label: 'A', tier: 'calls' }, { begin: 1.5, end: 1.7, label: 'A', tier: 'calls' },
      { begin: 5.0, end: 5.1, label: 'C', tier: 'calls' },
      { begin: 8.0, end: 8.1, label: 'B', tier: 'calls' }, { begin: 8.3, end: 8.5, label: 'C', tier: 'calls' },
      { begin: 10.0, end: 10.8, label: 'L', tier: 'noise' }, { begin: 12.0, end: 20.0, label: 'traffic', tier: 'noise' },
      { begin: 0.0, end: 30.0, label: 'play', tier: 'comments' },
    ]),
    // 2 層目 P-02: うなり 1 回（3.0）と、うなり 2 回の塊（7.0〜7.5。すぐ隣 7.6 に息があっても塊は うなり のまま）。
    // 息が 0.5 秒ごとに 20 回（30〜40 秒）→ maxSec 6 で 2 塊に割れる。50〜51 秒の息 3 回は 50.6 の うめき と重なるので捨てる
    T('04 Annotations/SecondLayer/P-02-S-P_1.Table', [
      { begin: 3.0, end: 3.2, label: 'A', tier: 'calls' }, { begin: 7.0, end: 7.2, label: 'A', tier: 'calls' }, { begin: 7.4, end: 7.5, label: 'A', tier: 'calls' }, { begin: 7.6, end: 7.8, label: 'E', tier: 'calls' },
      ...Array.from({ length: 20 }, (_, i) => ({ begin: 30 + i * 0.5, end: 30.2 + i * 0.5, label: 'E', tier: 'calls' })),
      { begin: 50.0, end: 50.2, label: 'E', tier: 'calls' }, { begin: 50.5, end: 50.7, label: 'E', tier: 'calls' }, { begin: 51.0, end: 51.2, label: 'E', tier: 'calls' }, { begin: 50.6, end: 50.9, label: 'D', tier: 'calls' },
    ]),
  ];
  const p = pickClips(tables, { perType: 2 });
  assert.equal(p.layer, 'SecondLayer');
  const growl = p.clips.filter(c => c.type === 'うなり');
  // セッション順に 1 本ずつ: P-01 の 3 回の塊 → P-02 の 2 回の塊（1 回の塊より先）。perType 2 なのでここまで
  assert.deepEqual(growl.map(c => [c.stem, c.calls, c.begin, c.end]), [['P-01-S-P_1', 3, 0.25, 1.82], ['P-02-S-P_1', 2, 6.75, 7.62]]);
  assert.deepEqual(p.counts['うなり'], { all: 3, mixed: 0, multi: 2, picked: 2, stems: 2 });
  assert.deepEqual(p.counts['吠え／キャン'], { all: 1, mixed: 1, multi: 0, picked: 1, stems: 1 }, '8.3 の吠えは くんくん と混ざって捨てた');
  assert.deepEqual(p.counts['くんくん'], { all: 0, mixed: 1, multi: 0, picked: 0, stems: 0 });
  // 2026-11-27: 混ざった塊（くんくん 8.0 + 吠え 8.3）は捨てずに '混ざり'（mixed）として取る。mix に中身、mixes に組み合わせの数
  assert.deepEqual(p.clips.filter(c => c.type === '混ざり').map(c => [c.dir, c.stem, c.begin, c.end, c.calls, c.mix]), [['mixed', 'P-01-S-P_1', 7.75, 8.62, 2, 'くんくん+吠え／キャン']]);
  assert.deepEqual(p.counts['混ざり'], { all: 1, mixed: 0, multi: 1, picked: 1, stems: 1, dog: 1, human: 0 });
  assert.deepEqual(p.mixes, { 'くんくん+吠え／キャン': 1 }, '息の塊が うめき と重なったもの（50 秒台）は混ざりに入れない');
  assert.deepEqual(p.mixPlan, { dog: { slots: 2, all: 1, quota: { 'くんくん+吠え／キャン': 1 } }, human: { slots: 5, all: 0, quota: {} } }, '2026-11-29: 混ざり の配分（犬の声同士 perType 本・人の声入り 5 本の別枠）');
  assert.deepEqual(p.clips.filter(c => c.type === '人の声').map(c => [c.dir, c.begin, c.end, c.calls]), [['human', 9.75, 10.92, 1]], 'noise の tier でも人の声は拾う');
  assert.ok(!p.clips.some(c => c.begin >= 12 && c.begin < 20), 'traffic は拾わない');
  const pant = p.clips.filter(c => c.type === '息');
  assert.deepEqual(p.counts['息'], { all: 3, mixed: 1, multi: 2, picked: 2, stems: 1 }, '6 秒を超えるところで塊を割る（2 塊）＋ 7.6 の 1 回。50 秒台は うめき と重なって捨てる');
  assert.deepEqual(pant.map(c => c.calls), [12, 8], '2 回以上の塊を先に取るので 7.6 の 1 回は perType 2 に入らない');
  assert.deepEqual(p.counts['うめき'], { all: 1, mixed: 0, multi: 0, picked: 1, stems: 1 }, 'うめき の側は息と重なっても捨てない');
  assert.ok(p.clips.every(c => c.dir === (CLIP_TYPES[c.type] ?? 'mixed')));
  const md = clipPlanReport(p, { perType: 2 });
  assert.match(md, /^### 切り出す塊（SecondLayer の注釈/);
  assert.match(md, /\| うなり \| growl \| 3 \| 0 \| 2 \| 2 \| 2 \|/);
  assert.match(md, /\| くんくん \| whine \| 0 \| 1 \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| 混ざり \| mixed \| 1 \| — \| 1 \| 1 \| 1 \|/);
  assert.match(md, /- 合計 \d+ 本・[\d.]+ 秒（2 回以上鳴いた塊 5 本）/);
  assert.match(md, /- 混ざりの内訳（.*）: くんくん\+吠え／キャン 1\n/);
  assert.match(md, /- 混ざりの選び方: 犬の声同士 1 塊 → 1 本（くんくん\+吠え／キャン 1）／人の声入り 0 塊 → 0 本\n/);
  assert.match(md, /混ざり は犬の声同士 2 本と人の声入り 5 本の別枠で/);
  // 2 層目が無ければ全部の表（1 層目）から
  const p1 = pickClips(tables.slice(0, 1));
  assert.equal(p1.layer, '（全部の表）');
  assert.deepEqual(p1.clips.map(c => [c.type, c.begin]), [['うなり', 0.25]]);
  assert.deepEqual(pickClips([]).clips, []);
});

test('apportion（2026-11-29）: 塊の数に比例して本数を配る（最大剰余法）。配る本数は塊の数以下、合計は slots、0 本は入れない', () => {
  assert.deepEqual(apportion({ A: 15, B: 11, C: 7, D: 4, E: 4 }, 20), { A: 7, B: 5, C: 4, D: 2, E: 2 });
  assert.deepEqual(apportion({ 'その他+人の声': 36, 'ぶつぶつ+人の声': 9, 'うなり+人の声': 5 }, 5), { 'その他+人の声': 4, 'ぶつぶつ+人の声': 1 }, '端数 .6 と .5 → 36 の方に');
  assert.deepEqual(apportion({ A: 3, B: 1 }, 10), { A: 3, B: 1 }, 'slots が合計以上なら全部');
  assert.deepEqual(apportion({ A: 1, B: 1, C: 1 }, 2), { A: 1, B: 1 }, '同じ端数なら名前順');
  assert.deepEqual(apportion({ A: 2, B: 1 }, 1), { A: 1 }, '切り捨て 0・0、端数 .67 > .33 → A');
  assert.deepEqual(apportion({}, 5), {});
  assert.deepEqual(apportion({ A: 3 }, 0), {});
  assert.deepEqual(Object.values(apportion({ A: 97, B: 2, C: 1 }, 20)).reduce((p, v) => p + v, 0), 20, '合計は slots');
});

test('pickClips（2026-11-29）: 混ざり は中身の組み合わせごとに取る（犬の声同士 perType 本・人の声入り mixedHuman 本の別枠、塊の数に比例、組み合わせの中ではセッション順）', () => {
  // 4 セッション。各セッションの最初の混ざり（10 秒）は「その他+人の声」（I 10.0 + L 10.3）。11-28 までの「セッション順に 1 本ずつ」だと perType 4 で 4 本とも人の声入りになる並び。
  // 犬の声同士: うなり+ぶつぶつ（A+H）6 塊（P-01 ×3・P-02 ×2・P-03 ×1）、うなり+吠え（A+C）2 塊（P-01 50 秒・P-04 20 秒）、ぶつぶつ+吠え（H+C）1 塊（P-02 40 秒）。
  // 人の声入り: その他+人の声 4 塊、うなり+人の声（A+L）1 塊（P-03 30 秒）
  const pair = (t, x, y) => [{ begin: t, end: t + 0.2, label: x, tier: 'calls' }, { begin: t + 0.4, end: t + 0.6, label: y, tier: 'calls' }];
  const T = (stem, rows) => ({ name: `04 Annotations/SecondLayer/${stem}.Table`, rows });
  const tables = [
    T('P-01-S-P_1', [...pair(10, 'I', 'L'), ...pair(20, 'A', 'H'), ...pair(30, 'A', 'H'), ...pair(40, 'A', 'H'), ...pair(50, 'A', 'C')]),
    T('P-02-S-P_1', [...pair(10, 'I', 'L'), ...pair(20, 'A', 'H'), ...pair(30, 'A', 'H'), ...pair(40, 'H', 'C')]),
    T('P-03-S-P_1', [...pair(10, 'I', 'L'), ...pair(20, 'A', 'H'), ...pair(30, 'A', 'L')]),
    T('P-04-S-P_1', [...pair(10, 'I', 'L'), ...pair(20, 'A', 'C')]),
  ];
  const p = pickClips(tables, { perType: 4, mixedHuman: 2 });
  assert.deepEqual(p.mixes, { 'その他+人の声': 4, 'うなり+ぶつぶつ': 6, 'うなり+吠え／キャン': 2, 'ぶつぶつ+吠え／キャン': 1, 'うなり+人の声': 1 });
  assert.deepEqual(p.counts['混ざり'], { all: 14, mixed: 0, multi: 14, picked: 6, stems: 4, dog: 9, human: 5 });
  // 犬の声同士 9 塊に 4 本: 6/9×4=2.67・2/9×4=0.89・1/9×4=0.44 → 切り捨て 2・0・0、端数で うなり+吠え → うなり+ぶつぶつ の順に 1 ずつ
  assert.deepEqual(p.mixPlan, {
    dog: { slots: 4, all: 9, quota: { 'うなり+ぶつぶつ': 3, 'うなり+吠え／キャン': 1 } },
    human: { slots: 2, all: 5, quota: { 'その他+人の声': 2 } },
  });
  const mixed = p.clips.filter(c => c.type === '混ざり').map(c => [c.mix, c.stem, c.begin]);
  assert.deepEqual(mixed, [
    ['うなり+ぶつぶつ', 'P-01-S-P_1', 19.75], ['うなり+ぶつぶつ', 'P-02-S-P_1', 19.75], ['うなり+ぶつぶつ', 'P-03-S-P_1', 19.75], // 組み合わせの中ではセッション順に 1 本ずつ
    ['うなり+吠え／キャン', 'P-04-S-P_1', 19.75], // 2026-11-30: 前の組み合わせが P-03 で終わったので P-04 から回す（11-29 までは P-01 の 49.75）
    ['その他+人の声', 'P-01-S-P_1', 9.75], ['その他+人の声', 'P-02-S-P_1', 9.75], // P-04 の次＝P-01 に戻る
  ], '犬の声同士が先、人の声入りは別枠、回し始めは前の組み合わせの続き');
  assert.ok(p.clips.filter(c => c.type === '混ざり').every(c => c.dir === 'mixed' && c.calls === 2));
  // 純な塊は無い（全部 2 種類の塊）ので種類の行は 0。うなり・吠え の mixed（混ざって外した数）は従来どおり数える
  assert.equal(p.counts['うなり'].picked, 0);
  assert.equal(p.counts['うなり'].mixed, 9, 'A を含む塊 = 6 + 2 + 1（うなり+人の声）');
  const md = clipPlanReport(p, { perType: 4 });
  assert.match(md, /- 混ざりの選び方: 犬の声同士 9 塊 → 4 本（うなり\+ぶつぶつ 3・うなり\+吠え／キャン 1）／人の声入り 5 塊 → 2 本（その他\+人の声 2）\n/);
  assert.match(md, /\| 混ざり \| mixed \| 14 \| — \| 14 \| 6 \| 4 \|/);
  // 既定（perType 20・mixedHuman 5）なら全部入る（犬 9 ≤ 20、人 5 ≤ 5）
  const p0 = pickClips(tables);
  assert.equal(p0.counts['混ざり'].picked, 14);
  assert.deepEqual(p0.mixPlan.human.quota, { 'その他+人の声': 4, 'うなり+人の声': 1 });
});

test('pickClips（2026-11-30）: 混ざり の組み合わせの中の回し始めは前の組み合わせで最後に取った幹の次（P-01 に偏らない）。種類の取り方（うなり など）は従来どおり先頭から', () => {
  // 4 セッションとも「うなり+ぶつぶつ」(A+H) と「うなり+吠え」(A+C) と「ぶつぶつ+吠え」(H+C) を 1 塊ずつ持つ（計 12 塊、全部 犬の声同士）。
  // 11-29 までの取り方だと perType 3 → A+H 1・A+C 1・H+C 1 が全部 P-01。純な うなり（A 2 回の塊）も各セッションに 1 つ
  const pair = (t, x, y) => [{ begin: t, end: t + 0.2, label: x, tier: 'calls' }, { begin: t + 0.4, end: t + 0.6, label: y, tier: 'calls' }];
  const T = (stem, rows) => ({ name: `04 Annotations/SecondLayer/${stem}.Table`, rows });
  const tables = ['P-01-S-P_1', 'P-02-S-P_1', 'P-03-S-P_1', 'P-04-S-P_1'].map(s => T(s, [...pair(10, 'A', 'H'), ...pair(20, 'A', 'C'), ...pair(30, 'H', 'C'), ...pair(40, 'A', 'A')]));
  const p = pickClips(tables, { perType: 3 });
  assert.deepEqual(p.mixPlan.dog.quota, { 'うなり+ぶつぶつ': 1, 'うなり+吠え／キャン': 1, 'ぶつぶつ+吠え／キャン': 1 }, '4 塊ずつ 3 組に 3 本 → 1 本ずつ（同数なら名前順）');
  assert.deepEqual(p.clips.filter(c => c.type === '混ざり').map(c => [c.mix, c.stem]), [
    ['うなり+ぶつぶつ', 'P-01-S-P_1'], ['うなり+吠え／キャン', 'P-02-S-P_1'], ['ぶつぶつ+吠え／キャン', 'P-03-S-P_1'],
  ], '3 本が 3 頭（11-29 までは 3 本とも P-01）');
  assert.deepEqual(p.clips.filter(c => c.type === 'うなり').map(c => c.stem), ['P-01-S-P_1', 'P-02-S-P_1', 'P-03-S-P_1'], '種類の取り方は従来どおり P-01 から');
  // 組み合わせに無い幹は飛ばして次へ（配分が同数なら組み合わせは名前順＝うなり+ぶつぶつ が先）
  const p2 = pickClips([T('P-01-S-P_1', [...pair(10, 'A', 'C')]), T('P-02-S-P_1', [...pair(10, 'A', 'H')]), T('P-03-S-P_1', [...pair(10, 'A', 'H')]), T('P-04-S-P_1', [...pair(10, 'A', 'C')])], { perType: 2 });
  assert.deepEqual(p2.mixPlan.dog.quota, { 'うなり+ぶつぶつ': 1, 'うなり+吠え／キャン': 1 });
  assert.deepEqual(p2.clips.filter(c => c.type === '混ざり').map(c => [c.mix, c.stem]), [['うなり+ぶつぶつ', 'P-02-S-P_1'], ['うなり+吠え／キャン', 'P-04-S-P_1']], 'P-01 に A+H は無いので P-02、その次の組み合わせは P-03 から回して（A+C が無いので）P-04');
  // 幹が 1 つしか無ければ従来どおり（添字は 0 に戻る）
  const p1 = pickClips([T('P-01-S-P_1', [...pair(10, 'A', 'H'), ...pair(20, 'A', 'C')])], { perType: 2 });
  assert.deepEqual(p1.clips.filter(c => c.type === '混ざり').map(c => c.stem), ['P-01-S-P_1', 'P-01-S-P_1']);
});

test('clipFileName / clipIndex / clipIndexMap（2026-11-28）: 切り出しの索引（dir/ファイル名 → 種類・中身・注釈の回数）。ファイル名は 11-26 からの形のまま。壊れた JSON は空', () => {
  const clips = [
    { type: '混ざり', dir: 'mixed', stem: 'P-01-S-P_1', begin: 7.75, end: 8.62, calls: 2, mix: 'くんくん+吠え／キャン' },
    { type: 'うなり', dir: 'growl', stem: 'P-02-S-P_1', begin: 0, end: 1.2, calls: 3 },
  ];
  assert.equal(clipFileName(clips[0]), 'P-01-S-P_1_0007750.wav');
  assert.equal(clipFileName(clips[1]), 'P-02-S-P_1_0000000.wav');
  const idx = clipIndex(clips);
  assert.deepEqual(idx, [
    { file: 'mixed/P-01-S-P_1_0007750.wav', type: '混ざり', dir: 'mixed', stem: 'P-01-S-P_1', begin: 7.75, end: 8.62, calls: 2, mix: 'くんくん+吠え／キャン' },
    { file: 'growl/P-02-S-P_1_0000000.wav', type: 'うなり', dir: 'growl', stem: 'P-02-S-P_1', begin: 0, end: 1.2, calls: 3 },
  ], '混ざり以外には mix を付けない');
  // JSON 文字列（{ clips: [...] } でも配列でも）→ Map
  const m = clipIndexMap(JSON.stringify({ at: 'x', clips: idx }));
  assert.equal(m.size, 2);
  assert.equal(m.get('mixed/P-01-S-P_1_0007750.wav').mix, 'くんくん+吠え／キャン');
  assert.equal(m.get('growl/P-02-S-P_1_0000000.wav').calls, 3);
  assert.equal(clipIndexMap(idx).size, 2);
  assert.equal(clipIndexMap('{broken').size, 0);
  assert.equal(clipIndexMap({ clips: [{ nofile: 1 }] }).size, 0);
  // pickClips の結果からそのまま作れる（fixtures の合成の注釈）
  const entries = unzip(zipBuf).filter(e => !isJunk(e.name));
  const tables = pickRavenFiles(entries).map(e => ({ name: e.name, ...parseRavenTable(e.data.toString('utf8')) }));
  const p = pickClips(tables);
  const all = clipIndex(p.clips);
  assert.equal(all.length, p.clips.length);
  assert.ok(all.every(c => c.file === `${c.dir}/${c.stem}_${String(Math.round(c.begin * 1000)).padStart(7, '0')}.wav`));
  assert.ok(all.filter(c => c.type === '混ざり').every(c => c.mix.includes('+')) && all.filter(c => c.type !== '混ざり').every(c => !('mix' in c)));
});

test('widenClip（2026-11-30）: 塊が 2 秒より短ければ前へ足して 2 秒に、先頭で足りなければ後ろへ、2 秒以上ならそのまま、ファイルの長さを超えない', () => {
  assert.deepEqual(widenClip({ begin: 7.75, end: 8.62 }, 100), { begin: 6.62, end: 8.62 }, '前へ 1.13 秒');
  assert.deepEqual(widenClip({ begin: 0.25, end: 1.1 }, 100), { begin: 0, end: 2 }, '先頭で足りない分は後ろへ');
  assert.deepEqual(widenClip({ begin: 10, end: 13.5 }, 100), { begin: 10, end: 13.5 }, '2 秒以上はそのまま');
  assert.deepEqual(widenClip({ begin: 0.1, end: 0.9 }, 1.5), { begin: 0, end: 1.5 }, 'ファイルが 2 秒より短ければ全部');
  assert.deepEqual(widenClip({ begin: 98.9, end: 99.6 }, 100), { begin: 97.6, end: 99.6 });
  assert.deepEqual(widenClip({ begin: 5, end: 5.5 }, 100, { minSec: 3 }), { begin: 2.5, end: 5.5 });
  assert.deepEqual(widenClip({ begin: 5, end: 5.5 }, 100, { minSec: 0 }), { begin: 5, end: 5.5 }, '0 なら広げない');
});
