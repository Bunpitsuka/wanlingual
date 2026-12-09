// FSD50K のメタデータ読み（ground truth の CSV・clips_info のライセンス → 犬系クラスのライセンスごとの件数）の単体テスト（ネット不要。2026-12-03）。
// fixtures/fsd50k-ground_truth.zip・fsd50k-metadata.zip は Python の zipfile で作った合成データ（本物のクリップは入れていない。
// 形は FSD50K の公開情報（vocabulary.csv はヘッダ無し `index,label,mid`、dev.csv は `fname,labels,mids,split`、eval.csv は split 無し、
// *clips_info*.json は { "<fname>": { title, description, tags, license, uploader } }）に合わせた。本物の形は lab-yamnet の run で確かめる）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FSD50K, fsd50kUrl, pickFsd50kFiles, recordFiles, fmtBytes, pickEvalAudioParts, fsd50kAudioReport, fsd50kKind, fsd50kCc0Report, fsd50kFeatureReport, FSD50K_KINDS, peakTimeOf, pickFsd50kSegments, fsd50kYamnetReport, parseCsv, parseVocabulary, parseGroundTruth, licenseKind, LICENSE_KINDS, COMMERCIAL_OK, dogClasses, clipLicenses, countDogClips, fsd50kReport } from '../lab/fsd50k.mjs';
import { unzip, isJunk } from '../lab/playpant.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const gt = unzip(fs.readFileSync(path.join(here, '../fixtures/fsd50k-ground_truth.zip'))).filter(e => !isJunk(e.name));
const meta = unzip(fs.readFileSync(path.join(here, '../fixtures/fsd50k-metadata.zip')));
const text = (entries, re) => entries.find(e => re.test(e.name)).data.toString('utf8');

test('Zenodo の URL と記録 JSON からのファイル名の選び方（無ければ既定の名前）', () => {
  assert.equal(fsd50kUrl(FSD50K.files.groundTruth), 'https://zenodo.org/api/records/4060432/files/FSD50K.ground_truth.zip/content');
  assert.equal(fsd50kUrl('FSD50K.metadata.zip', { api: false }), 'https://zenodo.org/records/4060432/files/FSD50K.metadata.zip?download=1');
  const rec = { files: [{ key: 'FSD50K.dev_audio.zip' }, { key: 'FSD50K.ground_truth.zip' }, { key: 'FSD50K.metadata.zip' }, { key: 'FSD50K.doc.zip' }] };
  assert.deepEqual(pickFsd50kFiles(rec), { groundTruth: 'FSD50K.ground_truth.zip', metadata: 'FSD50K.metadata.zip', keys: rec.files.map(f => f.key) });
  assert.deepEqual(pickFsd50kFiles(null), { groundTruth: 'FSD50K.ground_truth.zip', metadata: 'FSD50K.metadata.zip', keys: [] });
  assert.deepEqual(pickFsd50kFiles('not json').keys, []);
  assert.equal(pickFsd50kFiles({ files: [{ key: 'FSD50K.audio_metadata.zip' }, { key: 'fsd50k_metadata_v2.zip' }] }).metadata, 'fsd50k_metadata_v2.zip', 'audio の付く名前は選ばない');
});

test('recordFiles: 記録 JSON の files を名前と大きさで並べる（size が無ければ null、読めなければ []）。fmtBytes は GB/MB/KB', () => {
  const rec = { files: [{ key: 'FSD50K.eval_audio.z01', size: 4294967296 }, { key: 'FSD50K.eval_audio.zip', size: 850000000 }, { key: 'FSD50K.metadata.zip' }, { bad: 1 }] };
  assert.deepEqual(recordFiles(rec), [
    { key: 'FSD50K.eval_audio.z01', size: 4294967296 }, { key: 'FSD50K.eval_audio.zip', size: 850000000 }, { key: 'FSD50K.metadata.zip', size: null },
  ]);
  assert.deepEqual(recordFiles(JSON.stringify(rec)).length, 3);
  assert.deepEqual(recordFiles(null), []);
  assert.deepEqual(recordFiles('not json'), []);
  assert.equal(fmtBytes(4294967296), '4.29 GB');
  assert.equal(fmtBytes(377400000), '377.4 MB');
  assert.equal(fmtBytes(123456), '123 KB');
  assert.equal(fmtBytes(null), '?');
});

test('parseCsv: 引用符の中のカンマ・改行・"" を扱い、CRLF と BOM と空行を吸収する', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n1,"x,y"\r\n\r\n2,"he said ""hi""\nthere"\n'), [['a', 'b'], ['1', 'x,y'], ['2', 'he said "hi"\nthere']]);
  assert.deepEqual(parseCsv(''), []);
});

test('vocabulary.csv（ヘッダ無し）と dev.csv / eval.csv（labels は引用符つきのカンマ区切り、eval は split 無し）が読める', () => {
  const vocab = parseVocabulary(text(gt, /vocabulary\.csv$/));
  assert.equal(vocab.length, 12);
  assert.deepEqual(vocab[2], { index: 2, label: 'Bark', mid: '/m/05tny_' });
  assert.deepEqual(parseVocabulary('index,label,mid\n0,Dog,/m/0bt9lr\n'), [{ index: 0, label: 'Dog', mid: '/m/0bt9lr' }], 'ヘッダ行があれば飛ばす');
  const dev = parseGroundTruth(text(gt, /dev\.csv$/));
  assert.deepEqual(dev.header, ['fname', 'labels', 'mids', 'split']);
  assert.equal(dev.rows.length, 7);
  assert.deepEqual(dev.rows[0], { fname: '1001', labels: ['Bark', 'Dog', 'Domestic_animals_and_pets', 'Animal'], split: 'train' });
  const ev = parseGroundTruth(text(gt, /eval\.csv$/));
  assert.deepEqual(ev.header, ['fname', 'labels', 'mids']);
  assert.deepEqual(ev.rows[1], { fname: '2002', labels: ['Yip', 'Bark', 'Dog', 'Domestic_animals_and_pets', 'Animal'], split: '' });
  const noHeader = parseGroundTruth('7,"Dog,Animal","/m/0bt9lr,/m/0jbk",val\n');
  assert.deepEqual(noHeader, { header: [], rows: [{ fname: '7', labels: ['Dog', 'Animal'], split: 'val' }] }, 'ヘッダが無ければ 1・2・4 列目');
  assert.deepEqual(parseGroundTruth(''), { header: [], rows: [] });
});

test('licenseKind: Freesound の URL を CC0 / CC BY / CC BY-NC / Sampling+ / その他 に。商用可は CC0 と CC BY だけ', () => {
  assert.equal(licenseKind('http://creativecommons.org/publicdomain/zero/1.0/'), 'CC0');
  assert.equal(licenseKind('http://creativecommons.org/licenses/by/3.0/'), 'CC BY');
  assert.equal(licenseKind('https://creativecommons.org/licenses/by/4.0/'), 'CC BY');
  assert.equal(licenseKind('http://creativecommons.org/licenses/by-nc/3.0/'), 'CC BY-NC');
  assert.equal(licenseKind('Attribution Noncommercial'), 'CC BY-NC');
  assert.equal(licenseKind('http://creativecommons.org/licenses/sampling+/1.0/'), 'Sampling+');
  assert.equal(licenseKind('https://creativecommons.org/licenses/by-sa/4.0/'), 'その他', 'BY-SA は商用可に数えない');
  assert.equal(licenseKind(''), 'その他');
  assert.equal(licenseKind(undefined), 'その他');
  assert.deepEqual(LICENSE_KINDS, ['CC0', 'CC BY', 'CC BY-NC', 'Sampling+', 'その他']);
  assert.deepEqual(COMMERCIAL_OK, ['CC0', 'CC BY']);
});

test('dogClasses: AudioSet の犬系の名前だけ（Cat・Animal・Speech は入らない）。clipLicenses は fname → 区分（題名・投稿者は読まない）', () => {
  const vocab = parseVocabulary(text(gt, /vocabulary\.csv$/));
  assert.deepEqual(dogClasses(vocab), ['Bark', 'Bow-wow', 'Dog', 'Growling', 'Howl', 'Whimper_(dog)', 'Yip']);
  const lic = clipLicenses(text(meta, /dev_clips_info/));
  assert.equal(lic.size, 7);
  assert.equal(lic.get('1001'), 'CC0');
  assert.equal(lic.get('1002'), 'CC BY-NC');
  assert.equal(lic.get('1006'), 'Sampling+');
  assert.equal(clipLicenses('not json').size, 0);
  assert.equal(clipLicenses([{ id: 5, license: 'http://creativecommons.org/licenses/by/3.0/' }]).get('5'), 'CC BY', '配列の形でも拾う');
});

test('countDogClips + fsd50kReport: クラス × ライセンスの件数、「犬系のどれか」は Dog の無い Growling（猫）を除く、ライセンスが引けない本は その他', () => {
  const vocab = parseVocabulary(text(gt, /vocabulary\.csv$/));
  const res = countDogClips(vocab, [
    { name: 'dev', rows: parseGroundTruth(text(gt, /dev\.csv$/)).rows, lic: clipLicenses(text(meta, /dev_clips_info/)) },
    { name: 'eval', rows: parseGroundTruth(text(gt, /eval\.csv$/)).rows, lic: clipLicenses(text(meta, /eval_clips_info/)) },
  ]);
  const by = l => res.classes.find(c => c.label === l).by;
  assert.deepEqual(by('Dog').dev, { CC0: 2, 'CC BY': 1, 'CC BY-NC': 1, 'Sampling+': 1, 'その他': 0, total: 5 });
  assert.deepEqual(by('Dog').all, { CC0: 3, 'CC BY': 2, 'CC BY-NC': 1, 'Sampling+': 1, 'その他': 0, total: 7 });
  assert.equal(by('Growling').dev.CC0, 1, '猫の Growling（1003、CC0）もクラスの行には入る');
  assert.deepEqual(res.dogUnion.by.dev, { CC0: 2, 'CC BY': 1, 'CC BY-NC': 1, 'Sampling+': 1, 'その他': 0, total: 5 }, '猫の Growling は「犬系のどれか」に入らない');
  assert.deepEqual(res.dogUnion.by.all, { CC0: 3, 'CC BY': 2, 'CC BY-NC': 1, 'Sampling+': 1, 'その他': 0, total: 7 });
  assert.deepEqual(res.dogIds.CC0, ['1001', '1007', '2002'], '昇順。猫の 1003 は入らない');
  assert.deepEqual(res.dogIds['CC BY'], ['1005', '2001']);
  assert.equal(res.unknown, 0, '2003（ライセンス無し）は犬系ではないので数えない');
  assert.deepEqual(res.sets, [{ name: 'dev', n: 7, withLicense: 7 }, { name: 'eval', n: 3, withLicense: 2 }]);
  assert.equal(res.licensesSeen['（不明）'], 1);
  const md = fsd50kReport(res);
  assert.match(md, /\| Dog \| 合計 \| 3 \| 2 \| 1 \| 1 \| 0 \| 7 \| \*\*5\*\* \|/);
  assert.match(md, /犬系のどれかが付くクリップ 7 本のうち、商用可は 5 本（CC0 3・CC BY 2）/);
  assert.match(md, /CC0 の犬系クリップの Freesound ID（先頭 3 本／3）: 1001, 1007, 2002/);
  assert.match(md, /音声は落としていない/);
  // ライセンスが引けない犬系の本は その他 に入り、unknown に数える
  const res2 = countDogClips(vocab, [{ name: 'dev', rows: parseGroundTruth(text(gt, /dev\.csv$/)).rows, lic: new Map() }]);
  assert.equal(res2.unknown, 5);
  assert.deepEqual(res2.dogUnion.by.all, { CC0: 0, 'CC BY': 0, 'CC BY-NC': 0, 'Sampling+': 0, 'その他': 5, total: 5 });
  assert.match(fsd50kReport(res2), /ライセンスが引けなかった 5 本は その他 に入れた/);
  // 犬系クラスが 1 つも無ければ表は出さず、vocabulary を確かめる案内だけ
  const res3 = countDogClips([{ index: 0, label: 'Speech', mid: '' }], [{ name: 'dev', rows: [], lic: new Map() }]);
  assert.match(fsd50kReport(res3), /見つからない/);
  assert.doesNotMatch(fsd50kReport(res3), /\| クラス \|/);
});

test('pickEvalAudioParts: eval 音声の分割だけを .z01 → .zip の順に（dev・metadata は選ばない。無ければ []）', () => {
  const rec = { files: [
    { key: 'FSD50K.dev_audio.z01', size: 4e9 }, { key: 'FSD50K.eval_audio.zip', size: 3.04e9 }, { key: 'FSD50K.metadata.zip', size: 6.7e6 },
    { key: 'FSD50K.eval_audio.z01', size: 3.22e9 }, { key: 'FSD50K.dev_audio.zip', size: 2e9 }, { key: 'FSD50K.ground_truth.zip', size: 3e5 },
  ] };
  assert.deepEqual(pickEvalAudioParts(rec).map(f => f.key), ['FSD50K.eval_audio.z01', 'FSD50K.eval_audio.zip']);
  assert.deepEqual(pickEvalAudioParts({ files: [{ key: 'FSD50K.eval_audio.zip' }, { key: 'FSD50K.eval_audio.z02' }, { key: 'FSD50K.eval_audio.z01' }] }).map(f => f.key), ['FSD50K.eval_audio.z01', 'FSD50K.eval_audio.z02', 'FSD50K.eval_audio.zip']);
  assert.deepEqual(pickEvalAudioParts(null), []);
  assert.deepEqual(pickEvalAudioParts({ files: [{ key: 'FSD50K.dev_audio.zip' }] }), []);
});

test('fsd50kAudioReport: 落とした分割・区分ごとの本数と長さ・所要秒の表（zip が無ければ一言）', () => {
  assert.match(fsd50kAudioReport({ parts: [] }), /eval 音声 zip が無い/);
  const md = fsd50kAudioReport({
    parts: [{ key: 'FSD50K.eval_audio.z01', size: 3.22e9, seconds: 1200 }, { key: 'FSD50K.eval_audio.zip', size: 3.04e9, seconds: 1100.4 }], entries: 10231,
    kinds: [{ kind: 'CC0', dir: 'cc0', stock: 241, found: 86, extracted: 85, bytes: 90e6, seconds: 12.3, errors: ['12345: zip: CRC が合わない'],
      wavs: [{ id: '1', seconds: 2.5, sr: 44100 }, { id: '2', seconds: 10, sr: 44100 }, { id: '3', seconds: 30, sr: 48000 }] }],
    extractSeconds: 15,
  });
  assert.match(md, /FSD50K\.eval_audio\.z01（3\.22 GB、1200 秒）、FSD50K\.eval_audio\.zip（3\.04 GB、1100 秒）＝合計 6\.26 GB。zip の中のファイル 10,231 本/);
  assert.match(md, /\| CC0 → `cc0\/` \| 241 \| 86 \| 85 \| 90\.0 MB \| 0\.7 分 \| 10\.0 秒（2\.5〜30\.0） \| 44\.1 kHz 2・48\.0 kHz 1 \| 12 \|/);
  assert.match(md, /- CC0: 12345: zip: CRC が合わない/);
  assert.match(md, /抜くのにかかった時間 15 秒/);
  const none = fsd50kAudioReport({ parts: [{ key: 'a.zip', size: 1e9, seconds: null }], entries: 3, kinds: [{ kind: 'CC0', dir: 'cc0', stock: 0, found: 0, extracted: 0, bytes: 0, seconds: 0, wavs: [], errors: [] }], extractSeconds: 0 });
  assert.match(none, /\| CC0 → `cc0\/` \| 0 \| 0 \| 0 \| 0 KB \| — \| — \| — \| 0 \|/);
  assert.match(none, /a\.zip（1\.00 GB）/);
});

test('fsd50kKind / fsd50kCc0Report（2026-12-08）: 成果物から置いた CC0 の WAV の一覧（本数・長さ・sr、Bark／Growling の印で粗く分けた表）。無ければ「取れていない」', () => {
  assert.equal(fsd50kKind(['Bark', 'Dog', 'Animal']), '吠え');
  assert.equal(fsd50kKind(['Growling', 'Dog']), 'うなり');
  assert.equal(fsd50kKind(['Dog', 'Bark', 'Growling', 'Animal']), '吠え+うなり');
  assert.equal(fsd50kKind(['Dog', 'Domestic_animals_and_pets', 'Animal']), 'Dog だけ');
  assert.equal(fsd50kKind(undefined), '（印なし）');
  const none = fsd50kCc0Report([], { runId: '47684447985' });
  assert.match(none, /^\*\*FSD50K の CC0 の犬（lab-fsd50k-audio の成果物 fsd50k-cc0、run 47684447985。/);
  assert.match(none, /- 成果物から WAV が 1 本も取れていない（.*FSD50K_CC0_RUN_ID/);
  assert.doesNotMatch(none, /\| Freesound ID \|/);
  const rows = [
    { id: '10', seconds: 2.5, sr: 44100, labels: ['Bark', 'Dog', 'Animal'] },
    { id: '20', seconds: 10, sr: 44100, labels: ['Dog', 'Growling', 'Animal'] },
    { id: '30', seconds: 30, sr: 48000, labels: ['Dog', 'Animal'] },
    { id: '40', seconds: 4, sr: 44100, labels: ['Bark', 'Growling', 'Dog'] },
    { id: '50', seconds: 6, sr: 44100 }, // eval.csv に無い ID（印が引けない）
  ];
  const md = fsd50kCc0Report(rows);
  // 5 本、合計 52.5 秒 = 0.9 分、中央値（2.5/4/6/10/30）= 6.0、最短〜最長 2.5〜30.0、sr は多い順
  assert.match(md, /- WAV \*\*5 本\*\*、長さの合計 \*\*0\.9 分\*\*、1 本 中央値 6\.0 秒（2\.5〜30\.0）、サンプリング周波数 44\.1 kHz 4・48\.0 kHz 1\n/);
  assert.match(md, /\| 吠え \| 1 \| 0\.0 分 \| 2\.5 秒 \|\n\| 吠え\+うなり \| 1 \| 0\.1 分 \| 4\.0 秒 \|\n\| うなり \| 1 \| 0\.2 分 \| 10\.0 秒 \|\n\| Dog だけ \| 1 \| 0\.5 分 \| 30\.0 秒 \|\n/);
  assert.match(md, /- 印が引けなかった本 1（eval\.csv に無い ID）/);
  assert.match(md, /<details><summary>1 本ごと（5 本）<\/summary>/);
  assert.match(md, /\| 10 \| 2\.5 \| 44100 \| Bark、Dog、Animal \|\n/);
  assert.match(md, /\| 50 \| 6\.0 \| 44100 \| — \|\n/);
  assert.match(md, /まだ本体の検出器にも YAMNet にも通していない/);
  // 印が 1 本も無い（ground truth zip が無い夜）→ 種類の表は出さず、一言だけ
  const noLabels = fsd50kCc0Report(rows.map(({ labels, ...r }) => r));
  assert.doesNotMatch(noLabels, /\| 種類（eval\.csv の印） \|/);
  assert.match(noLabels, /種類（Bark／Growling の印）は ground truth zip（eval\.csv）が無いので出していない/);
  // 空の labels（印が空）は「Dog だけ」ではなく表に入る本として数える
  assert.match(fsd50kCc0Report([{ id: '1', seconds: 1, sr: 44100, labels: [] }]), /\| Dog だけ \| 1 \|/);
});

test('fsd50kFeatureReport（2026-12-09）: CC0 の犬を塊ごとに種類別の表に。基準 ESC-50 の行、1 本ごとの表、空なら空文字', () => {
  assert.equal(fsd50kFeatureReport([], []), '');
  const c = (n, o = {}) => ({ n, lvlDrop: 0.5, dur: 0.15, gap: n >= 2 ? 0.4 : null, f0: 500, cent: 1500, top: 'alarm', topP: 0.5, ...o });
  const fsd = [
    { id: '10', fsdKind: '吠え', seconds: 5, n: 6, peakDb: -8, clusterDrops: [c(3), c(3, { top: 'play' })] },
    { id: '20', fsdKind: 'うなり', seconds: 20, n: 1, peakDb: -20, clusterDrops: [c(1, { f0: 130, top: 'threat', gap: null })] },
    { id: '30', fsdKind: 'Dog だけ', seconds: 0.3, n: 0, peakDb: -50, clusterDrops: [] },
    { id: '35', fsdKind: 'Dog だけ', seconds: 20, n: 0, peakDb: -10, peak: 0.316, thr: 0.4, clusterDrops: [] }, // ピークは大きいのに しきい値 ≥ ピーク（静かな区間が無い）
    { id: '36', fsdKind: 'Dog だけ', seconds: 20, n: 0, peakDb: -10, peak: 0.316, thr: 0.06, clusterDrops: [] }, // しきい値はピークの下 → 45 ms 未満
    { id: '37', fsdKind: 'Dog だけ', seconds: 20, n: 3, peakDb: -10, peak: 0.316, thr: 0.06, clusterDrops: [{ n: 0, lvlDrop: 0 }] }, // 全体では 3 回、塊で掛け直すと 0
    { id: '40', seconds: 3, n: 2, peakDb: -15, clusterDrops: [c(2, { f0: 0, lvlDrop: 6 })] }, // 印が引けなかった本（fsdKind 無し）
  ];
  const base = [
    { source: 'ESC-50', category: 'dog', n: 4, peakDb: -7, clusterDrops: [c(2), c(2, { lvlDrop: 5 })] },
    { source: 'ESC-50', category: 'cat', n: 2, peakDb: -7, clusterDrops: [c(2, { top: 'lonely' })] }, // 犬以外は基準に入れない
    { source: 'CC0', category: 'dog(cc0)', n: 2, peakDb: -7, clusterDrops: [c(2, { top: 'lonely' })] },
  ];
  const md = fsd50kFeatureReport(fsd, base);
  assert.match(md, /^### FSD50K の CC0 の犬 7 本を本体の検出器に通した結果/);
  assert.match(md, /ファイルは 0\.3〜20\.0 秒とばらばら/);
  assert.match(md, /基準の行は ESC-50 の吠え 1 本/);
  // 種類の並びは FSD50K_KINDS の順、ある種類だけ（吠え+うなり は無いので行も無い）
  assert.deepEqual(FSD50K_KINDS, ['吠え', '吠え+うなり', 'うなり', 'Dog だけ', '（印なし）']);
  assert.doesNotMatch(md, /\| dog\(fsd:cc0\) 吠え\+うなり \|/);
  // 吠え: 1 本・拾えた 1・塊 2・2 回以上 2・回数 3・長さ 150・間隔 400・f0 500・取れず 0%・cent 1500・lvlDrop 0.5・>4 dB 0%・ピーク −8・警戒 1・遊ぼう 1・威嚇 0/2
  assert.match(md, /\| dog\(fsd:cc0\) 吠え \| 1 \| 1 \| 2 \| 2 \| 3 \| 150 \| 400 \| 500 \| 0% \| 1500 \| 0\.5 \| 0% \| -8\.0 \| 警戒 1・遊ぼう 1 \| 0\/2 \|\n/);
  // うなり: 1 回だけの塊 → 2 回以上 0、間隔・lvlDrop は —、威嚇 1/1
  assert.match(md, /\| dog\(fsd:cc0\) うなり \| 1 \| 1 \| 1 \| 0 \| 1 \| 150 \| — \| 130 \| 0% \| 1500 \| — \| — \| -20\.0 \| 威嚇 1 \| 1\/1 \|\n/);
  // Dog だけ: 4 本のうち拾えた 1（37）も塊では 0 → 塊 0、ピーク中央値は −50/−10/−10/−10 の上側 −10
  assert.match(md, /\| dog\(fsd:cc0\) Dog だけ \| 4 \| 1 \| 0 \| 0 \| — \| — \| — \| — \| — \| — \| — \| — \| -10\.0 \| — \| — \|\n/);
  // 印なし: f0 0 の塊 → f0 —・取れず 100%、lvlDrop 6 → >4 dB 100%
  assert.match(md, /\| dog\(fsd:cc0\) （印なし） \| 1 \| 1 \| 1 \| 1 \| 2 \| 150 \| 400 \| — \| 100% \| 1500 \| 6\.0 \| 100% \| -15\.0 \| 警戒 1 \| 0\/1 \|\n/);
  // 全部: 7 本・拾えた 4・塊 4・2 回以上 3・威嚇 1/4
  assert.match(md, /\| \*\*全部\*\* \| 7 \| 4 \| 4 \| 3 \| .* \| 警戒 2・遊ぼう 1・威嚇 1 \| 1\/4 \|\n/);
  // 基準は ESC-50 の dog だけ（cat・CC0 の さみしい は入らない）: 塊 2、lvlDrop 中央値 5.0（0.5, 5 の 2 つなら他の表と同じ floor(0.5·n) で上側）、>4 dB 50%
  assert.match(md, /\| 基準: ESC-50 吠え（NC） \| 1 \| 1 \| 2 \| 2 \| 2 \| 150 \| 400 \| 500 \| 0% \| 1500 \| 5\.0 \| 50% \| -7\.0 \| 警戒 2 \| 0\/2 \|\n/);
  assert.doesNotMatch(md, /\| 基準: ESC-50 吠え（NC） \|[^\n]*さみしい/);
  // 拾えなかった理由: −48 以下（小さい）／しきい値 ≥ ピーク／45 ms 未満。しきい値 0.4 → −8.0 dBFS、0.06 → −24.4 dBFS
  assert.match(md, /- 声を拾えなかった本 3（30 Dog だけ ピーク -50\.0／しきい値 — dBFS＝-48 dBFS 以下（小さい）、35 Dog だけ ピーク -10\.0／しきい値 -8\.0 dBFS＝しきい値 ≥ ピーク（静かな区間が無い）、36 Dog だけ ピーク -10\.0／しきい値 -24\.4 dBFS＝45 ms 未満）/);
  assert.match(md, /- ファイル全体では拾えたのに、塊で掛け直すと 0 回になった本 1（37 Dog だけ 回数 3・塊 1）/);
  assert.match(md, /<details><summary>1 本ごと（7 本。/);
  assert.match(md, /\| 35 \| Dog だけ \| 20\.0 \| 0 \| 0 \| — \| — \| — \| — \| -10\.0 \| -8\.0 \| しきい値 ≥ ピーク（静かな区間が無い） \| — \|\n/);
  assert.match(md, /\| 20 \| うなり \| 20\.0 \| 1 \| 1 \| 130 \| 150 \| 1500 \| — \| -20\.0 \| — \|  \| 威嚇 1 \|\n/);
  assert.match(md, /\| 40 \| — \| 3\.0 \| 2 \| 1 \| — \| 150 \| 1500 \| 6\.0 \| -15\.0 \| — \|  \| 警戒 1 \|\n/);
  // 塊で 0 になった本が無ければその行は出ない
  assert.doesNotMatch(fsd50kFeatureReport(fsd.filter(r => r.id !== '37'), base), /塊で掛け直すと 0 回になった本/);
  // 基準の行が無い（ESC-50 が落とせなかった夜）でも表は出る
  assert.doesNotMatch(fsd50kFeatureReport(fsd, []), /基準: ESC-50/);
});

// 3 歩目（2026-12-10）: YAMNet に通す区間の選び方と、種類ごとの犬らしさの表
test('pickFsd50kSegments: 塊は maxClusters まで、塊が無い本はピーク周りの minSec 秒を 1 つ、peakTimeOf はいちばん大きいフレームの時刻', () => {
  const cl = [{ start: 0.5, end: 2.5, n: 3 }, { start: 4, end: 6, n: 1 }, { start: 8, end: 10, n: 2 }];
  assert.deepEqual(pickFsd50kSegments(cl, 12), [{ start: 0.5, end: 2.5, n: 3, how: '塊' }, { start: 4, end: 6, n: 1, how: '塊' }]);
  assert.equal(pickFsd50kSegments(cl, 12, { maxClusters: 0 }).length, 3); // 0 = 全部
  assert.equal(pickFsd50kSegments(cl, 12, { maxClusters: 1 }).length, 1);
  // 塊なし: ピーク 5.0 秒 → 5.12 で終わる 2 秒（前を足す）
  assert.deepEqual(pickFsd50kSegments([], 12, { peakSec: 5 }), [{ start: 3.12, end: 5.12, n: 0, how: 'ピーク周り' }]);
  // ピークが先頭近く → 0 から 2 秒（後ろへ足す）。ファイルが 2 秒より短ければ全体
  assert.deepEqual(pickFsd50kSegments([], 12, { peakSec: 0.3 }), [{ start: 0, end: 2, n: 0, how: 'ピーク周り' }]);
  assert.deepEqual(pickFsd50kSegments(undefined, 1.2, { peakSec: 0.9 }), [{ start: 0, end: 1.2, n: 0, how: 'ピーク周り' }]);
  assert.deepEqual(pickFsd50kSegments([], 0), []);
  // peakTimeOf: 16 kHz の 3 秒、2.0 秒のところだけ大きい
  const sr = 16000, x = new Float32Array(sr * 3);
  for (let i = 0; i < 800; i++) x[sr * 2 + i] = 0.5;
  const t = peakTimeOf(x, sr);
  assert.ok(Math.abs(t - 2.03) < 0.05, `peak ${t}`);
  assert.equal(peakTimeOf(new Float32Array(sr), sr), 1024 / 2 / sr); // 全部 0 なら最初のフレーム
});

test('fsd50kYamnetReport: 種類ごとの行（塊／ピーク周り の「犬」・本・中央値・最頻）と 1 本ごとの表', () => {
  const seg = (dog, how = '塊', top = 'Dog', o = {}) => ({ start: 0, end: 2, n: how === '塊' ? 2 : 0, how, seconds: 2, dog, dogSum: dog, top: [top, 'Animal'], ms: 900, ...o });
  const rows = [
    { id: '10', fsdKind: '吠え', seconds: 5, segs: [seg(0.9), seg(0.8, '塊', 'Bark', { ms: 700 })] },
    { id: '11', fsdKind: '吠え', seconds: 9, segs: [seg(0.1, 'ピーク周り', 'Speech')] },  // 拾えなかった本。YAMNet も落とす
    { id: '20', fsdKind: 'うなり', seconds: 20, segs: [seg(0.2), seg(0.4)] },             // 1 区間は落ちるが本としては「犬」
    { id: '30', fsdKind: 'Dog だけ', seconds: 3, segs: [] },                               // 区間なし（読めなかった等）
    { id: '40', seconds: 3, segs: [seg(0.5, 'ピーク周り')] },                             // 印なし
  ];
  const md = fsd50kYamnetReport(rows);
  assert.match(md, /^### FSD50K の CC0 の犬 5 本を YAMNet に通した結果/);
  assert.match(md, /1 本 2 塊まで通した/);
  assert.match(fsd50kYamnetReport(rows, { maxClusters: 0 }), /1 本 全部通した/);
  // 吠え: 2 本、塊 2＋ピーク周り 1、全区間 2/3、塊 2/2、ピーク周り 0/1、本 1/2、中央値 0.8（0.1, 0.8, 0.9 の floor(1.5)=1 番目）、最頻 Bark 1・Dog 1（同数は名前順）、ms 中央値 900
  assert.match(md, /\| dog\(fsd:cc0\) 吠え \| 2 \| 2＋1 \| 2\/3（67%） \| 2\/2（100%） \| 0\/1（0%） \| 1\/2（50%） \| 80% \| Bark 1・Dog 1 \| 900 \|\n/);
  // うなり: 塊 2、犬 1/2、本 1/1（1 区間でも犬）、ピーク周り は —
  assert.match(md, /\| dog\(fsd:cc0\) うなり \| 1 \| 2＋0 \| 1\/2（50%） \| 1\/2（50%） \| — \| 1\/1（100%） \| 40% \| Dog 2 \| 900 \|\n/);
  // Dog だけ: 区間なし → 全部 —
  assert.match(md, /\| dog\(fsd:cc0\) Dog だけ \| 1 \| 0＋0 \| — \| — \| — \| — \| — \| — \| — \|\n/);
  // 印なし: ピーク周り 1、犬 1/1
  assert.match(md, /\| dog\(fsd:cc0\) （印なし） \| 1 \| 0＋1 \| 1\/1（100%） \| — \| 1\/1（100%） \| 1\/1（100%） \| 50% \| Dog 1 \| 900 \|\n/);
  // 全部: 5 本、塊 4＋ピーク周り 2、犬 4/6、本 3/4（区間のある本 4 のうち）
  assert.match(md, /\| \*\*全部\*\* \| 5 \| 4＋2 \| 4\/6（67%） \| 3\/4（75%） \| 1\/2（50%） \| 3\/4（75%） \| /);
  assert.match(md, /今回: 全区間 6 のうち「犬」4（67%）/);
  // 1 本ごと
  assert.match(md, /\| 10 \| 吠え \| 5\.0 \| 塊 0\.0–2\.0s 90%／塊 0\.0–2\.0s 80% \| Dog／Bark \|\n/);
  assert.match(md, /\| 11 \| 吠え \| 9\.0 \| ピ 0\.0–2\.0s 10% \| Speech \|\n/);
  assert.match(md, /\| 30 \| Dog だけ \| 3\.0 \| — \| — \|\n/);
  assert.match(md, /\| 40 \| — \| 3\.0 \| ピ 0\.0–2\.0s 50% \| Dog \|\n/);
  assert.equal(fsd50kYamnetReport([]), '');
});
