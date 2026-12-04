// FSD50K のメタデータ読み（ground truth の CSV・clips_info のライセンス → 犬系クラスのライセンスごとの件数）の単体テスト（ネット不要。2026-12-03）。
// fixtures/fsd50k-ground_truth.zip・fsd50k-metadata.zip は Python の zipfile で作った合成データ（本物のクリップは入れていない。
// 形は FSD50K の公開情報（vocabulary.csv はヘッダ無し `index,label,mid`、dev.csv は `fname,labels,mids,split`、eval.csv は split 無し、
// *clips_info*.json は { "<fname>": { title, description, tags, license, uploader } }）に合わせた。本物の形は lab-yamnet の run で確かめる）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FSD50K, fsd50kUrl, pickFsd50kFiles, recordFiles, fmtBytes, parseCsv, parseVocabulary, parseGroundTruth, licenseKind, LICENSE_KINDS, COMMERCIAL_OK, dogClasses, clipLicenses, countDogClips, fsd50kReport } from '../lab/fsd50k.mjs';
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
