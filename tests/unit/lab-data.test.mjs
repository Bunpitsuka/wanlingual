// 検証データの選び方と、しきい値表の集計の単体テスト（ネット不要）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickEsc50, NON_DOG, PER_CLASS } from '../lab/fetch-data.mjs';
import { thresholdReport, clusterReport, minSecReport, clusterCell, eventDistReport, eventToneReport } from '../lab/report.mjs';

const csv = ['filename,fold,target,category,esc10,src_file,take',
  ...Array.from({ length: 45 }, (_, i) => `${5 - (i % 5)}-${1000 + i}-A-0.wav,1,0,dog,True,${1000 + i},A`),
  ...NON_DOG.flatMap(c => Array.from({ length: 7 }, (_, i) => `1-${2000 + i}-A-5.wav,1,5,${c},False,${2000 + i},A`)),
  '1-3000-A-10.wav,1,10,rain,False,3000,A',
].join('\n');

test('ESC-50: dog は全部、犬以外は各クラス先頭 5 本、他クラスは入れない', () => {
  const p = pickEsc50(csv);
  assert.equal(p.filter(r => r.category === 'dog').length, 45);
  for (const c of NON_DOG) assert.equal(p.filter(r => r.category === c).length, PER_CLASS);
  assert.equal(p.filter(r => r.category === 'rain').length, 0);
  const dogs = p.filter(r => r.category === 'dog').map(r => r.file);
  assert.deepEqual(dogs, [...dogs].sort(), 'ファイル名順で安定している');
});

test('しきい値表: 犬の拾い率と犬以外の誤判定率が出る。片方しか無ければ空', () => {
  const dog = (d, i) => ({ file: `d${i}`, category: 'dog', source: 'ESC-50', dog: d, dogMean: d / 2 });
  const cat = (d, i) => ({ file: `c${i}`, category: 'cat', source: 'ESC-50', dog: d, dogMean: d / 2 });
  const rows = [0.9, 0.8, 0.5, 0.2].map(dog).concat([0.05, 0.35].map(cat), [{ file: 'bark4.wav', category: '合成', source: 'fixtures', dog: 0.01, dogMean: 0 }]);
  const md = thresholdReport(rows);
  assert.match(md, /本物の犬 4 本 vs 犬以外 2 本/);
  assert.match(md, /\| 0\.3 \| 3\/4（75%） \| 1\/2（50%） \| cat 1 \|/);
  assert.match(md, /\| 0\.4 \| 3\/4（75%） \| 0\/2（0%） \| — \|/);
  assert.equal(thresholdReport(rows.filter(r => r.category === 'dog')), '');
});

test('塊ごとの表: 塊単位の拾い率・誤判定率と「全部落ちる犬の本」が出る。塊が無ければ空', () => {
  const c = (dog, dogSum, dogTop = 'Bark') => ({ start: 0, end: 0.5, n: 1, dog, dogSum, dogTop });
  const rows = [
    { file: 'd1', category: 'dog', source: 'ESC-50', clusters: [c(0.9, 0.95), c(0.5, 0.6)] },
    { file: 'd2', category: 'dog', source: 'ESC-50', clusters: [c(0.2, 0.35, 'Whimper (dog)')] }, // 最大なら 0.3 で落ちる、合計なら通る
    { file: 'd3', category: 'dog', source: 'ESC-50', clusters: [] },
    { file: 'c1', category: 'cat', source: 'ESC-50', clusters: [c(0.05, 0.1), c(0.35, 0.4)] },
    { file: 'bark4.wav', category: '合成', source: 'fixtures', clusters: [c(0.01, 0.02)] },
  ];
  const md = clusterReport(rows);
  assert.match(md, /犬 3 本 → 3 塊、犬以外 1 本 → 2 塊/);
  assert.match(md, /塊が 1 つも出なかった本: 犬 1\/3、犬以外 0\/1/);
  assert.match(md, /\| 0\.3 \| 2\/3（67%） \| 1\/2（50%） \| 3\/3（100%） \| 1\/2（50%） \| 1／0 \|/);
  assert.match(md, /Bark 2、Whimper \(dog\) 1/);
  assert.equal(clusterReport(rows.map(r => ({ ...r, clusters: undefined }))), '');
  assert.equal(clusterCell(rows[0].clusters), '2塊: 90/50%');
  assert.equal(clusterCell([]), '0塊');
  assert.equal(clusterCell(undefined), '—');
});

test('塊を最低 2〜3 秒に広げた比較表: 範囲ごと・しきい値ごとの拾い率と、救われた／落ちた塊が出る。無ければ空', () => {
  const c = (dog, start, end) => ({ start, end, n: 1, dog, dogSum: dog, dogTop: 'Bark', ms: Math.round((end - start) * 300) });
  const rows = [
    { file: 'd1.wav', category: 'dog', source: 'ESC-50', clusters: [c(0.9, 1, 2), c(0.1, 3, 4)], clustersMin: { 2: [c(0.95, 0, 2), c(0.5, 2, 4)], 3: [c(0.97, 0, 3), c(0.6, 1, 4)] } },
    { file: 'd2.wav', category: 'dog', source: 'ESC-50', clusters: [c(0.02, 2, 3)], clustersMin: { 2: [c(0.05, 1, 3)], 3: [c(0.35, 0, 3)] } },  // 3 秒で救われる
    { file: 'd3.wav', category: 'dog', source: 'ESC-50', clusters: [c(0.4, 2, 3)], clustersMin: { 2: [c(0.2, 1, 3)], 3: [c(0.25, 0, 3)] } },  // 広げると落ちる
    { file: 'c1.wav', category: 'cat', source: 'ESC-50', clusters: [c(0.05, 1, 2)], clustersMin: { 2: [c(0.1, 0, 2)], 3: [c(0.32, 0, 3)] } },  // 3 秒で誤判定
    { file: 'bark4.wav', category: '合成', source: 'fixtures', dog: 0.01 },
  ];
  const md = minSecReport(rows);
  assert.match(md, /\| そのまま \| 1\.00／1\.00 秒 \| 300 ms（10–90%: 300–300） \| 40% \| 0\.3 \| 2\/4（50%） \| 0\/1（0%） \| 1（d2） \|/);
  assert.match(md, /\| 最低 2 秒 \| 2\.00／2\.00 秒 \| 600 ms（10–90%: 600–600） \| 50% \| 0\.3 \| 2\/4（50%） \| 0\/1（0%） \| 2（d2、d3） \|/);
  assert.match(md, /\| 最低 3 秒 \| 3\.00／3\.00 秒 \| 900 ms（10–90%: 900–900） \| 60% \| 0\.3 \| 3\/4（75%） \| 1\/1（100%） \| 1（d3） \|/);
  assert.match(md, /最低 2 秒にすると（しきい値 0\.3）: 救われた犬の塊 1（d1#2 10→50%）、逆に落ちた犬の塊 1（d3#1 40→20%）、新たに誤判定した犬以外の塊 0/);
  assert.match(md, /最低 3 秒にすると（しきい値 0\.3）: 救われた犬の塊 2（d1#2 10→60%、d2#1 2→35%）、逆に落ちた犬の塊 1（d3#1 40→25%）、新たに誤判定した犬以外の塊 1（c1#1 5→32%）/);
  assert.equal(minSecReport(rows.map(r => ({ ...r, clustersMin: undefined }))), '');
  assert.equal(minSecReport(rows.filter(r => r.category === 'dog')), '');
});

test('dogcheckReport: 本体 dogcheck.js を本物のモデルに通した結果を 1 段落にする', async () => {
  const { dogcheckReport } = await import('../lab/report.mjs');
  assert.equal(dogcheckReport(null), '');
  const ok = { state: 'ready', error: null, loadMs: 4210, first: { isDog: true, dog: 0.861, dogTop: 'Bark', ms: 1203, sec: 2 }, second: { isDog: true, dog: 0.861, dogTop: 'Bark', ms: 870, sec: 2 } };
  const md = dogcheckReport(ok, { file: '1-100032-A-0.wav', labDog: 0.86 });
  assert.match(md, /読み込み 4\.2 秒で ready/);
  assert.match(md, /1-100032-A-0\.wav の最初の塊（前を足して 2\.00 秒）→ 犬らしさ 86%（実験室と同じ 86%）、犬/);
  assert.match(md, /1 回目 1203 ms、2 回目 870 ms/);
  assert.match(dogcheckReport(ok, { file: 'a.wav', labDog: 0.5 }), /ずれている/);
  assert.match(dogcheckReport({ ...ok, first: { ...ok.first, isDog: false, dog: 0.02 } }, { file: 'a.wav' }), /犬らしさ 2%、犬以外っぽい/);
  const ng = dogcheckReport({ state: 'failed', error: 'TensorFlow.js が読み込めません', loadMs: 30, first: null, second: null });
  assert.match(ng, /読み込めず（state: failed、TensorFlow\.js が読み込めません）/);
});

test('CC0 の声 1 回ごとの長さ・間隔の分布: 中央値・25–75%・境目を超える割合が出る。CC0 が無ければ空', () => {
  const ev = (start, dur) => ({ start, dur });
  const rows = [
    // くんくん 相当: 1 回が長め（0.8 秒）で間隔が広い
    { file: 'whimper.wav', category: 'dog(cc0)', source: 'CC0', seconds: 10, events: [ev(0, 0.8), ev(2, 0.9), ev(4, 0.5), ev(6, 1.2)] },
    // 吠え 相当: 短くて間隔が短い
    { file: 'bark.wav', category: 'dog(cc0)', source: 'CC0', seconds: 5, events: [ev(0, 0.15), ev(0.4, 0.15), ev(0.8, 0.2)] },
    { file: 'nothing.wav', category: 'dog(cc0)', source: 'CC0', seconds: 3, events: [] },
    { file: '1-100032-A-0.wav', category: 'dog', source: 'ESC-50', seconds: 5, events: [ev(0, 0.15)] }, // ESC-50 は表に出さない
  ];
  const md = eventDistReport(rows);
  assert.match(md, /\| whimper\.wav \| 10 \| 4 \| 900（800–1200） \| 75% \| 25% \| 1200 \| 1200（1100–1500） \| 0% \| 100% \|/);
  assert.match(md, /\| bark\.wav \| 5 \| 3 \| 150（150–200） \| 0% \| 100% \| 200 \| 250（250–250） \| 100% \| 0% \|/);
  assert.match(md, /\| nothing\.wav \| 3 \| 0 \| — \| — \| — \| — \| — \| — \| — \|/);
  assert.doesNotMatch(md, /1-100032/);
  assert.equal(eventDistReport(rows.filter(r => r.source !== 'CC0')), '');
});

test('CC0 の声 1 回ごとの f0・cent・level の分布: 低い／高い・こもった／明るい の割合と、最大の声からの dB 差が出る。f0 が無ければ空', () => {
  const ev = (f0, cent, level) => ({ start: 0, dur: 0.1, f0, cent, level });
  const rows = [
    // うなり 相当: 低くてこもった声。音量はそろっている（0.1 と 0.05 = 6 dB 差）
    { file: 'growl.wav', category: 'dog(cc0)', source: 'CC0', events: [ev(300, 1200, 0.1), ev(310, 1250, 0.1), ev(0, 1300, 0.05), ev(320, 1400, 0.1)] },
    // くんくん 相当: 高くて明るい声、小さい声が混ざる（0.2 → 0.02 = 20 dB 下）
    { file: 'whimper.wav', category: 'dog(cc0)', source: 'CC0', events: [ev(600, 1700, 0.2), ev(700, 1800, 0.02)] },
    { file: 'nothing.wav', category: 'dog(cc0)', source: 'CC0', events: [] },
    { file: '1-100032-A-0.wav', category: 'dog', source: 'ESC-50', events: [ev(500, 1500, 0.1)] }, // ESC-50 は表に出さない
  ];
  const md = eventToneReport(rows);
  // f0 が取れたのは 4 回中 3 回。f0 300/310/320 → 中央値 310、低い ≤320 は 100%、高い 0%、幅 20。cent 1200/1250/1300/1400 → 1300（1250–1400）、こもった 75%。音量は 0.1 が 3 回（-20 dBFS）と 0.05 が 1 回（6 dB 下）
  assert.match(md, /\| growl\.wav \| 4 \| 75% \| 310（300–320） \| 100% \| 0% \| 20 \| 1300（1250–1400） \| 75% \| 0% \| -20\.0（-20\.0–-20\.0） \| 0\.0（0\.0–6\.0） \|/);
  assert.match(md, /\| whimper\.wav \| 2 \| 100% \| 700（600–700） \| 0% \| 100% \| 100 \| 1800（1700–1800） \| 0% \| 100% \| -14\.0（-34\.0–-14\.0） \| 20\.0（0\.0–20\.0） \|/);
  assert.match(md, /\| nothing\.wav \| 0 \| — \| — \| — \| — \| — \| — \| — \| — \| — \| — \|/);
  assert.doesNotMatch(md, /1-100032/);
  assert.equal(eventToneReport(rows.filter(r => r.source !== 'CC0')), '');
  assert.equal(eventToneReport(rows.map(r => ({ ...r, events: r.events.map(({ start, dur }) => ({ start, dur })) }))), '', '長さ・間隔だけの古い events なら出さない');
});

test('MFCC の表: ESC-50 吠えの平均±σ を基準に、CC0 と犬以外で |z| ≥ 2 の係数を挙げる。吠えが 2 本未満なら空', async () => {
  const { mfccReport } = await import('../lab/report.mjs');
  // 吠え 4 本: c1 が 10/12/14/16（平均 13、σ ≒ 2.24）、c2〜c12 は全部 1/−1 の交互（平均 0、σ 1）
  const bark = (i, c1) => ({ file: `d${i}`, category: 'dog', source: 'ESC-50', mfcc: { frames: 100, mean: [50, c1, ...Array.from({ length: 11 }, () => (i % 2 ? 1 : -1))] } });
  const rows = [bark(1, 10), bark(2, 12), bark(3, 14), bark(4, 16),
    // くんくん 相当: c1 は吠えと同じ、c3 だけ +5（z = +5）
    { file: 'whimper.wav', category: 'dog(cc0)', source: 'CC0', mfcc: { frames: 30, mean: [40, 13, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0] } },
    // うなり 相当: 全部吠えの平均どおり → 離れた係数なし
    { file: 'growl.wav', category: 'dog(cc0)', source: 'CC0', mfcc: { frames: 20, mean: [40, 13, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } },
    { file: 'nothing.wav', category: 'dog(cc0)', source: 'CC0', mfcc: { frames: 0, mean: [] } }, // 声が無ければ表に出さない
    // 猫 2 本: c1 の平均が 4（z = (4−13)/2.24 ≒ −4.0）
    { file: 'c1', category: 'cat', source: 'ESC-50', mfcc: { frames: 10, mean: [40, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } },
    { file: 'c2', category: 'cat', source: 'ESC-50', mfcc: { frames: 10, mean: [40, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } },
  ];
  const md = mfccReport(rows);
  assert.match(md, /\| ESC-50 吠え（基準） \| 4 \| 400 \| 13\.0±2\.2 \| 0\.0±1\.0 \|/);
  assert.match(md, /\| whimper\.wav \| 1 \| 30 \| 13\.0 \| 0\.0 \| 5\.0 \|.*\| c3\(\+5\.0σ\) \|/);
  assert.match(md, /\| growl\.wav \| 1 \| 20 \|.*\| — \|\n/);
  assert.doesNotMatch(md, /nothing\.wav/);
  assert.match(md, /\| 犬以外: cat \| 2 \| 20 \| 4\.0 \|.*\| c1\(−4\.0σ\) \|/);
  assert.match(md, /CC0 2 本のうち.*\*\*1\/2\*\*。犬以外 1 クラスのうち.*1\/1/);
  assert.equal(mfccReport(rows.filter(r => r.category !== 'dog')), '');
  assert.equal(mfccReport([rows[0], ...rows.slice(4)]), '', '吠えが 1 本では σ が出ないので空');
  assert.match(mfccReport(rows.filter(r => r.source !== 'CC0')), /CC0 の 5 本.*はこの実行では取れていない/);
  assert.doesNotMatch(md, /サンプリング周波数/, 'sr が無い古い結果には sr の注意を出さない');
});

test('MFCC の表の sr の注意（2026-11-19）: 基準と CC0 の sr が同じなら一言、違う本があれば名指しで警告', async () => {
  const { mfccReport, mfccSrNote } = await import('../lab/report.mjs');
  const bark = (i, sr) => ({ file: `d${i}`, category: 'dog', source: 'ESC-50', sr, mfcc: { frames: 100, mean: [50, 10 + 2 * i, ...Array.from({ length: 11 }, () => (i % 2 ? 1 : -1))] } });
  const cc0 = (file, sr) => ({ file, category: 'dog(cc0)', source: 'CC0', sr, mfcc: { frames: 30, mean: Array(13).fill(0) } });
  const same = mfccReport([bark(1, 44100), bark(2, 44100), cc0('whimper.wav', 44100), cc0('growl.wav', 44100)]);
  assert.match(same, /- サンプリング周波数: 基準の吠え 44\.1 kHz、CC0 growl\.wav 44\.1 kHz、whimper\.wav 44\.1 kHz。基準と CC0 の sr は同じ/);
  const diff = mfccReport([bark(1, 44100), bark(2, 44100), cc0('whimper.wav', 16000), cc0('growl.wav', 44100)]);
  assert.match(diff, /\*\*whimper\.wav は基準と sr が違う\*\*.*16 kHz に落としてから/);
  assert.doesNotMatch(diff, /growl\.wav は基準と sr が違う/);
  assert.equal(mfccSrNote([{ file: 'd1' }], [cc0('x.wav', 16000)]), '', '基準に sr が無ければ出さない');
  assert.match(mfccSrNote([bark(1, 44100)], []), /基準の吠え 44\.1 kHz。基準と CC0 の sr は同じ/);
  assert.match(mfccSrNote([bark(1, 44100)], [{ file: 'y.wav', source: 'CC0' }]), /y\.wav 不明。基準と CC0 の sr は同じ/, 'sr 不明の本は違うとは言わない');
  // 2026-11-20: MFCC を 16 kHz に落として出した行（mfcc.sr）なら、元の sr が違っても警告ではなく「落としてから」の一言
  const at16 = r => ({ ...r, mfcc: { ...r.mfcc, sr: 16000, frame: 512, hop: 128 } });
  const unified = mfccReport([bark(1, 44100), bark(2, 44100), cc0('whimper.wav', 48000), cc0('growl.wav', 48000)].map(at16));
  assert.match(unified, /全部 16 kHz に落としてから frame 512 \/ hop 128 \/ メル 26/);
  assert.match(unified, /MFCC は全部 \*\*16 kHz に落としてから\*\*出した（元のファイルは 基準の吠え 44\.1 kHz、CC0 48 kHz。/);
  assert.doesNotMatch(unified, /は基準と sr が違う/);
  assert.match(mfccSrNote([at16(bark(1, 44100))], []), /16 kHz に落としてから\*\*出した（元のファイルは 基準の吠え 44\.1 kHz。/);
  const mixed = mfccSrNote([at16(bark(1, 44100))], [cc0('whimper.wav', 48000)]); // 片方だけ落としている（混在）なら従来の警告
  assert.match(mixed, /whimper\.wav は基準と sr が違う/);
});

test('塊ごとの lvlDrop の表: ESC-50 吠えの塊（2 回以上）の分布と、そろっている ≤1.5／ばらつく ≥5.5 の割合。CC0・犬以外は行ごと。吠えの塊が無ければ空', async () => {
  const { lvlDropReport } = await import('../lab/report.mjs');
  const c = (n, lvlDrop) => ({ start: 0, end: 1, n, lvlDrop });
  const rows = [
    // 吠え 2 本: 2 回以上の塊が 4 つ（0.5 / 1.0 / 3.0 / 6.0 dB）、1 回だけの塊が 1 つ（数えない）。ファイル全体は 2.0 / 4.5
    { file: 'd1', category: 'dog', source: 'ESC-50', n: 3, lvlDrop: 2.0, clusterDrops: [c(2, 0.5), c(3, 1.0), c(1, 0)] },
    { file: 'd2', category: 'dog', source: 'ESC-50', n: 4, lvlDrop: 4.5, clusterDrops: [c(2, 3.0), c(2, 6.0)] },
    // くんくん 相当: 塊 2 つとも小さい声が混ざる（5.0 / 7.0。≥5.5 は 7.0 だけ → 50%）
    { file: 'whimper.wav', category: 'dog(cc0)', source: 'CC0', n: 6, lvlDrop: 6.0, clusterDrops: [c(3, 5.0), c(3, 7.0)] },
    // 息 相当: 塊はあるが全部 1 回ずつ → 測れない
    { file: 'pant.wav', category: 'dog(cc0)', source: 'CC0', n: 2, lvlDrop: 0, clusterDrops: [c(1, 0), c(1, 0)] },
    { file: 'c1', category: 'cat', source: 'ESC-50', n: 2, lvlDrop: 1.0, clusterDrops: [c(2, 1.0)] },
    { file: 'old', category: 'dog', source: 'ESC-50', n: 1 }, // clusterDrops の無い古い行は無視
  ];
  const md = lvlDropReport(rows);
  // 吠え: 2 本・塊 5・2 回以上 4。0.5/1.0/3.0/6.0 → 中央値（floor(0.5*4)=2 番目）3.0、25% 1.0、75% 6.0、最大 6.0。≤1.5 は 2/4=50%、>4 は 1/4=25%、≥5.5 は 25%
  assert.match(md, /\| ESC-50 吠え（基準） \| 2 \| 5 \| 4 \| 3\.0 \| 1\.0–6\.0 \| 6\.0 \| 50% \| 25% \| 25% \|/);
  assert.match(md, /\| whimper\.wav \| 1 \| 2 \| 2 \| 7\.0 \| 5\.0–7\.0 \| 7\.0 \| 0% \| 100% \| 50% \|/);
  assert.match(md, /\| pant\.wav \| 1 \| 2 \| 0 \| — \| — \| — \| — \| — \| — \|/);
  assert.match(md, /\| 犬以外: cat \| 1 \| 1 \| 1 \| 1\.0 \| 1\.0–1\.0 \| 1\.0 \| 100% \| 0% \| 0% \|/);
  // ファイル全体 → 塊: 全体は 2.0 / 4.5（中央値 = 2 番目 4.5、>4 は 50%）→ 塊は 3.0、25%
  assert.match(md, /ファイル全体（5 秒、2 回以上鳴いた 2 本）の中央値 4\.5 dB → 塊ごと（4 塊）の中央値 3\.0 dB、>4 dB の割合 50% → 25%/);
  assert.match(md, /吠えの 25–75% の上（6\.0 dB）/);
  assert.doesNotMatch(md, /\| old \|/);
  assert.equal(lvlDropReport(rows.filter(r => r.category !== 'dog')), '');
  assert.equal(lvlDropReport([{ file: 'd', category: 'dog', source: 'ESC-50', n: 1, lvlDrop: 0, clusterDrops: [c(1, 0)] }]), '', '吠えの塊が 1 回ずつなら空');
  assert.match(lvlDropReport(rows.filter(r => r.source !== 'CC0')), /CC0 の 5 本.*はこの実行では取れていない/);
});

test('今夜の要点 3 行: 吠え検出率、塊の犬らしさ（最低 2 秒・0.3）、くんくん／うなり の lvlDrop と MFCC が吠えから離れたか。結果が無い行は「未実行」', async () => {
  const { highlightsReport } = await import('../lab/report.mjs');
  const c = (n, lvlDrop) => ({ start: 0, end: 1, n, lvlDrop });
  const mf = (c3, c4 = -8) => ({ frames: 100, mean: [30, 18, -7, c3, c4, 0, -4, 0.6, -2, 1, -1.5, 1.3, -0.8] });
  // 吠え 3 本（うち 1 本は拾えず n=0 で MFCC も無い → 基準は d1・d2 の 2 本）。c3 は -5 / -1 → 平均 -3、σ 2
  const feat = [
    { file: 'd1.wav', category: 'dog', source: 'ESC-50', n: 3, clusterDrops: [c(2, 0.5), c(3, 1.0)], mfcc: mf(-5) },
    { file: 'd2.wav', category: 'dog', source: 'ESC-50', n: 4, clusterDrops: [c(2, 3.0), c(2, 6.0)], mfcc: mf(-1) },
    { file: 'd3.wav', category: 'dog', source: 'ESC-50', n: 0, clusterDrops: [], mfcc: { frames: 0, mean: [] } },
    { file: 'c1.wav', category: 'cat', source: 'ESC-50', n: 1, clusterDrops: [c(1, 0)], mfcc: mf(0) },
    { file: 'c2.wav', category: 'cat', source: 'ESC-50', n: 0, clusterDrops: [], mfcc: { frames: 0, mean: [] } },
    // くんくん: 塊 5.0 / 7.0 → 中央値 7.0（吠えの 75% 点 6.0 より上）。c3 = 8 → z = (8 + 3) / 2 = +5.5σ
    { file: 'dog_whimper.wav', category: 'dog(cc0)', source: 'CC0', n: 6, clusterDrops: [c(3, 5.0), c(3, 7.0)], mfcc: mf(8) },
    // うなり: 2.4 → 吠えと重なる。c3 = -2 → 離れた係数なし
    { file: 'dog_growl_play.wav', category: 'dog(cc0)', source: 'CC0', n: 3, clusterDrops: [c(3, 2.4)], mfcc: mf(-2) },
  ];
  const k = dog => ({ dog });
  const yam = [
    { file: 'd1.wav', category: 'dog', source: 'ESC-50', clusters: [k(0.9), k(0.2)], clustersMin: { 2: [k(0.95), k(0.6)], 3: [k(0.9), k(0.7)] } },
    { file: 'dog_whimper.wav', category: 'dog(cc0)', source: 'CC0', clusters: [k(0.01), k(0.02)], clustersMin: { 2: [k(0.01), k(0.02)], 3: [k(0.01), k(0.02)] } },
    { file: 'c1.wav', category: 'cat', source: 'ESC-50', clusters: [k(0.0), k(0.5)], clustersMin: { 2: [k(0.0), k(0.1)], 3: [k(0.0), k(0.4)] } },
    { file: 'bark4.wav', category: '合成', source: 'fixtures', dog: 0.01 }, // clusters の無い行は数えない
  ];
  const { md, lines } = highlightsReport(feat, yam);
  assert.equal(lines.length, 3);
  assert.match(md, /^### 今夜の要点\n\n- /);
  // (1) 犬 3 本のうち拾えた 2（dog + dog(cc0) の 4 本中 n>0 は d1・d2・whimper・growl → 4/5）、犬以外 1/2
  assert.match(lines[0], /本物の犬 4\/5（80%）（ESC-50\+CC0） を拾い、犬以外 1\/2（50%） も「吠え」として拾う/);
  // (2) 最低 2 秒・0.3: 犬の塊 0.95/0.6/0.01/0.02 → 2/4、犬以外 0.0/0.1 → 0/2、全部落ちる本 dog_whimper
  assert.match(lines[1], /前を足して最低 2 秒、しきい値 0\.3/);
  assert.match(lines[1], /犬の塊 2\/4（50%） を「犬」、犬以外の塊 0\/2（0%） を誤って「犬」。塊が全部落ちる犬の本: dog_whimper$/);
  // (3) 吠えの塊 0.5/1.0/3.0/6.0 → 中央値 3.0、75% 点 6.0。くんくん 7.0 は上、うなり 2.4 は重なる。MFCC は くんくん c3(+5.5σ)、うなり なし（c3 = -2 → z = -0.5）
  assert.match(lines[2], /ESC-50 3 本、塊ごとの lvlDrop 中央値 3\.0 dB・75% 点 6\.0 dB/);
  assert.match(lines[2], /くんくん lvlDrop 7\.0 dB（吠えの 75% 点より上＝離れた）、MFCC で吠えから離れた係数 c3\(\+5\.5σ\)/);
  assert.match(lines[2], /うなり lvlDrop 2\.4 dB（吠えと重なる）、MFCC で吠えから離れた係数 なし/);
  // MFCC の sr の一言（2026-11-21）: mfcc.sr が無い（11-19 までの形）なら「元の sr のまま」、全部 16000 なら「16 kHz に落としてから」
  assert.match(lines[2], /75% 点 6\.0 dB、MFCC は元の sr のまま（sr が違う本の係数は比べられない））: くんくん/);
  const feat16 = feat.map(r => r.mfcc.frames ? { ...r, mfcc: { ...r.mfcc, sr: 16000, frame: 512, hop: 128 } } : r);
  assert.match(highlightsReport(feat16, yam).lines[2], /75% 点 6\.0 dB、MFCC は 16 kHz に落としてから）: くんくん lvlDrop 7\.0 dB/);
  // 基準だけ 16 kHz で CC0 が元の sr（混在）なら「元の sr のまま」に戻る
  const mixed = feat16.map(r => r.source === 'CC0' ? { ...r, mfcc: { ...r.mfcc, sr: undefined } } : r);
  assert.match(highlightsReport(mixed, yam).lines[2], /MFCC は元の sr のまま/);
  // 塊そのまま（clustersMin 無し）でも動く: 犬の塊 0.9/0.2/0.01/0.02 → 1/4、犬以外 0.0/0.5 → 1/2
  const plain = highlightsReport(feat, yam.map(r => ({ ...r, clustersMin: undefined })));
  assert.match(plain.lines[1], /塊そのまま、しきい値 0\.3）: 犬の塊 1\/4（25%） を「犬」、犬以外の塊 1\/2（50%）/);
  // 結果が無い側は「未実行」、CC0 が無ければその旨
  assert.match(highlightsReport(null, yam).lines[0], /^吠え検出: 未実行/);
  assert.match(highlightsReport(null, yam).lines[2], /^くんくん／うなり vs 吠え: 未実行/);
  assert.match(highlightsReport(feat, null).lines[1], /^塊の犬らしさ: 未実行/);
  assert.match(highlightsReport(feat.filter(r => r.source !== 'CC0'), yam).lines[2], /CC0 5 本がこの実行では取れていない/);
  assert.match(highlightsReport(feat, yam, { threshold: 0.5 }).lines[1], /しきい値 0\.5）: 犬の塊 2\/4/);
});

test('Dog play pant の切り出しの表（2026-11-26）: 種類ごとに 本数・拾えた本・2 回以上・lvlDrop の分布・長さ／f0／cent の中央値・吠えから離れた MFCC 係数。無ければ空', async () => {
  const { playpantFeatureReport } = await import('../lab/report.mjs');
  const { listData } = await import('../lab/fetch-data.mjs');
  const c = (n, lvlDrop) => ({ start: 0, end: 1, n, lvlDrop });
  const bark = (i, c1) => ({ file: `d${i}`, category: 'dog', source: 'ESC-50', n: 2, lvlDrop: 1, clusterDrops: [c(2, i)], mfcc: { frames: 100, mean: [50, c1, ...Array.from({ length: 11 }, () => (i % 2 ? 1 : -1))] } });
  const base = [bark(1, 10), bark(2, 12), bark(3, 14), bark(4, 16)]; // 塊の lvlDrop 1/2/3/4 → 中央値 3、75% 点 4
  const pp = (file, category, n, lvlDrop, dur, f0, cent, c3, peakDb, extra = {}) => ({ file, category, source: 'PlayPant', seconds: 1.5, n, lvlDrop, dur, f0, cent, peakDb, mfcc: { frames: n ? 10 : 0, mean: n ? [40, 13, 0, c3, 0, 0, 0, 0, 0, 0, 0, 0, 0] : [] }, ...extra });
  const rows = [
    pp('P-01_000250.wav', 'dog(pp:growl)', 3, 2.4, 0.18, 307, 900, 0, -20.0, { ppCalls: 3 }), pp('P-02_003000.wav', 'dog(pp:growl)', 1, 0, 0.2, 350, 1000, 0, -30.5), pp('P-03_001000.wav', 'dog(pp:growl)', 0, 0, 0, 0, 0, 0, -52.3),
    pp('P-01_008000.wav', 'dog(pp:whine)', 4, 5.5, 0.085, 459, 1248, 5), pp('P-02_009000.wav', 'dog(pp:whine)', 2, 5.0, 0.09, 470, 1300, 5),
    pp('P-01_010000.wav', 'human(pp)', 2, 3.0, 0.3, 200, 1500, 0, -25),
    // 2026-11-27: 拾えなかった理由。ピーク −48 dBFS 以下（絶対しきい値の下）と、越えているのに 0 回（45 ms 未満）
    // 2026-11-28: 混ざり には索引（clips.json）から ppMix（中身）・ppCalls（注釈の回数）が付く。P-06 は索引に無い本（— で出る）
    pp('P-04_000100.wav', 'dog(pp:mixed)', 0, 0, 0, 0, 0, 0, -48.0, { ppMix: 'うなり+吠え／キャン', ppCalls: 2 }), pp('P-05_000100.wav', 'dog(pp:mixed)', 0, 0, 0, 0, 0, 0, -40.2, { ppMix: 'うなり+人の声', ppCalls: 4 }), pp('P-06_000100.wav', 'dog(pp:mixed)', 0, 0, 0, 0, 0, 0, -60),
    pp('P-07_000100.wav', 'dog(pp:mixed)', 3, 3.3, 0.1, 400, 1100, 0, -12.5, { ppMix: 'うなり+吠え／キャン', ppCalls: 5 }),
  ];
  const md = playpantFeatureReport(rows, base);
  assert.match(md, /^### Dog play pant の切り出し（種類ごと 10 本）/);
  assert.match(md, /基準: ESC-50 の吠えの塊 4 個、中央値 3\.0 dB・75% 点 4\.0 dB・>4 dB 0%/);
  // うなり: 3 本・拾えた 2・2 回以上 1（lvlDrop 2.4）。長さの中央値は拾えた 2 本の 180/200 → floor(0.5*2)=1 番目 = 200、f0 350、cent 1000。MFCC は吠えどおり → —。
  // ピーク dBFS の中央値は 3 本の −52.3/−30.5/−20.0 → −30.5。拾えなかった 1 本（P-03、−52.3）は −48 dBFS 以下
  assert.match(md, /\| dog\(pp:growl\) \| 3 \| 2 \| 1 \| 2\.4 \| 2\.4–2\.4 \| 2\.4 \| 0% \| 200 \| 350 \| 1000 \| — \| -30\.5 \| −48 dBFS 以下 1 \|/);
  // くんくん: 2 本とも 2 回以上、5.0/5.5 → 中央値 5.5・>4 dB 100%、c3 の平均 5 → +5.0σ。peakDb 無し → —
  assert.match(md, /\| dog\(pp:whine\) \| 2 \| 2 \| 2 \| 5\.5 \| 5\.0–5\.5 \| 5\.5 \| 100% \| 90 \| 470 \| 1300 \| c3\(\+5\.0σ\) \| — \| — \|/);
  assert.match(md, /\| human\(pp\) \| 1 \| 1 \| 1 \| 3\.0 \|/);
  // 混ざり 4 本: 拾えた 1（P-07、3 回、lvlDrop 3.3）。ピーク中央値は −60/−48/−40.2/−12.5 → floor(0.5*4)=2 番目 = −40.2
  assert.match(md, /\| dog\(pp:mixed\) \| 4 \| 1 \| 1 \| 3\.3 \| 3\.3–3\.3 \| 3\.3 \| 0% \| 100 \| 400 \| 1100 \| — \| -40\.2 \| −48 dBFS 以下 2・45 ms 未満 1 \|/);
  // 2026-11-28: 混ざり の中身ごと（索引の付いた 3 本。多い順、同数なら名前順）。うなり+吠え 2 本（拾えた 1、lvlDrop 3.3、ピーク −48.0/−12.5 → 中央値 −12.5）、うなり+人の声 1 本
  assert.match(md, /- 混ざり 3 本の中身ごと（.*）: うなり\+吠え／キャン 2 本（拾えた 1、lvlDrop 中央値 3\.3 dB、ピーク中央値 -12\.5 dBFS）・うなり\+人の声 1 本（拾えた 0、lvlDrop 中央値 — dB、ピーク中央値 -40\.2 dBFS）\n/);
  // 2026-11-29: 犬の声同士（うなり+吠え 2 本: 拾えた 1・2 回以上 1・lvlDrop 3.3・ピーク −48.0/−12.5 → −12.5）／人の声入り（うなり+人の声 1 本: 拾えた 0）
  assert.match(md, /- 混ざり を 2 つに分けると: 犬の声同士 2 本（拾えた 1、2 回以上 1、lvlDrop 中央値 3\.3 dB・25–75% 3\.3–3\.3・>4 dB 0%、ピーク中央値 -12\.5 dBFS）／人の声入り 1 本（拾えた 0、2 回以上 0、lvlDrop 中央値 — dB・25–75% —・>4 dB —、ピーク中央値 -40\.2 dBFS）\n/);
  assert.ok(!playpantFeatureReport(rows.filter(r => !r.ppMix), base).includes('2 つに分けると'), '索引が無ければこの行も出ない');
  assert.match(md, /<details><summary>切り出し 1 本ごと（10 本）<\/summary>/);
  assert.match(md, /\| ファイル \| 種類 \| 中身（混ざり） \| 注釈の回数 \| 秒 \|/);
  assert.match(md, /\| P-03_001000\.wav \| dog\(pp:growl\) \| — \| — \| 1\.50 \| 0 \| — \| — \| — \| — \| -52\.3 \| −48 dBFS 以下 \|/);
  assert.match(md, /\| P-05_000100\.wav \| dog\(pp:mixed\) \| うなり\+人の声 \| 4 \| 1\.50 \| 0 \| — \| — \| — \| — \| -40\.2 \| 45 ms 未満 \|/);
  assert.match(md, /\| P-06_000100\.wav \| dog\(pp:mixed\) \| — \| — \| 1\.50 \| 0 \|/, '索引に無い本は中身・回数が —');
  assert.match(md, /\| P-01_000250\.wav \| dog\(pp:growl\) \| — \| 3 \| 1\.50 \| 3 \| 2\.4 \| 180 \| 307 \| 900 \| -20\.0 \|  \|/, '拾えた本は理由の欄が空');
  assert.ok(!playpantFeatureReport(rows.filter(r => !r.ppMix), base).includes('の中身ごと'), '索引が無ければ中身ごとの行は出ない');
  assert.match(md, /「拾えなかった理由」: .*0\.004 ≒ −48 dBFS/);
  assert.equal(playpantFeatureReport([], base), '');
  // 基準（ESC-50）が無くても表は出る（MFCC の列は —、lvlDrop の基準は — ）
  assert.match(playpantFeatureReport(rows, []), /吠えの塊 0 個、中央値 — dB/);
  assert.match(playpantFeatureReport(rows, []), /\| dog\(pp:whine\) \| 2 \| 2 \| 2 \| 5\.5 \|.*\| — \|\n/);
  // 2026-12-07: ルール判定 1 位の列。top が 1 本も無ければ列は — で 威嚇 の行は出ない
  assert.match(md, /\| dog\(pp:growl\) \| 3 \| 2 \| 1 \|.*\| −48 dBFS 以下 1 \| — \|\n/);
  assert.ok(!md.includes('威嚇** が 1 位'), 'top が無ければ 威嚇 の行は出ない');
  assert.match(md, /\| P-01_000250\.wav \| dog\(pp:growl\) \|.*\| -20\.0 \|  \| — \|\n/);
  const withTop = rows.map(r => r.file === 'P-01_000250.wav' ? { ...r, top: 'threat', topP: 0.41 } : r.file === 'P-02_003000.wav' ? { ...r, top: 'alarm', topP: 0.3 } : r.file === 'P-07_000100.wav' ? { ...r, top: 'threat', topP: 0.5 } : r.file === 'P-03_001000.wav' ? { ...r, top: 'threat' } : r);
  const md2 = playpantFeatureReport(withTop, base);
  // うなり: 拾えた 2 本が 威嚇 1・警戒 1（多い順、同数なら名前順＝alarm が先）。P-03 は拾えていない（n=0）ので top があっても数えない
  assert.match(md2, /\| dog\(pp:growl\) \| 3 \| 2 \| 1 \|.*\| −48 dBFS 以下 1 \| 警戒 1・威嚇 1 \|\n/);
  assert.match(md2, /\| dog\(pp:whine\) \| 2 \| 2 \| 2 \|.*\| — \| — \|\n/, 'top の無い種類は —');
  assert.match(md2, /\| dog\(pp:mixed\) \| 4 \| 1 \| 1 \|.*\| 威嚇 1 \|\n/);
  assert.match(md2, /- ルール判定で \*\*威嚇\*\* が 1 位になった本（.*）: dog\(pp:growl\) 1\/2・dog\(pp:mixed\) 1\/1。/);
  assert.match(md2, /\| P-01_000250\.wav \| dog\(pp:growl\) \|.*\| -20\.0 \|  \| 威嚇 41% \|\n/);
  assert.match(md2, /\| P-02_003000\.wav \| dog\(pp:growl\) \|.*\| 警戒 30% \|\n/);
  assert.match(md2, /\| P-03_001000\.wav \| dog\(pp:growl\) \|.*\| −48 dBFS 以下 \| — \|\n/, '拾えていない本は top があっても —');
  // listData は既定では切り出しを含めない（yamnet-check・highlights は従来どおり）
  assert.ok(listData().every(d => d.source !== 'PlayPant'));
  // 2026-12-08: FSD50K の CC0 の犬（成果物から置く）も既定では含めない。fsd50k: true のときだけ dog(fsd:cc0) の行（この環境に無ければ 0 本）
  assert.ok(listData({ playpant: true }).every(d => d.source !== 'FSD50K-CC0'));
  const fsd = listData({ fsd50k: true }).filter(d => d.source === 'FSD50K-CC0');
  assert.ok(fsd.every(d => d.category === 'dog(fsd:cc0)' && /^\d+$/.test(d.id) && d.file === `${d.id}.wav`));
});

test('Dog play pant の切り出しを YAMNet に通した表（2026-11-30）: 種類ごとに「犬」の本数（塊そのまま／最低 2 秒）・犬らしさの中央値・上位クラスの最頻、混ざり の 2 行、人の声が落ちる割合。無ければ空', async () => {
  const { playpantYamnetReport } = await import('../lab/report.mjs');
  const r = (file, category, dog, wideDog, top, extra = {}) => ({ file, category, source: 'PlayPant', seconds: 1.2, dog, dogSum: Math.min(1, dog + 0.05), dogTop: top[0], ms: 800, top, ...(wideDog == null ? {} : { wide: { seconds: 2, dog: wideDog, dogSum: Math.min(1, wideDog + 0.05), dogTop: top[0], ms: 900, top } }), ...extra });
  const rows = [
    r('P-01_000250.wav', 'dog(pp:growl)', 0.2, 0.5, ['Growling', 'Dog', 'Animal']), r('P-02_003000.wav', 'dog(pp:growl)', 0.6, 0.7, ['Dog', 'Growling', 'Animal']), r('P-03_001000.wav', 'dog(pp:growl)', 0.1, 0.1, ['Speech', 'Inside, small room', 'Dog']),
    r('P-01_010000.wav', 'human(pp)', 0.05, 0.02, ['Speech', 'Female speech, woman speaking', 'Narration, monologue']), r('P-02_010000.wav', 'human(pp)', 0.4, 0.35, ['Speech', 'Dog', 'Animal']),
    r('P-04_000100.wav', 'dog(pp:mixed)', 0.3, 0.45, ['Growling', 'Dog', 'Animal'], { ppMix: 'うなり+吠え／キャン', ppCalls: 2 }), r('P-05_000100.wav', 'dog(pp:mixed)', 0.1, 0.2, ['Speech', 'Growling', 'Animal'], { ppMix: 'うなり+人の声', ppCalls: 4 }),
  ];
  const md = playpantYamnetReport(rows);
  assert.match(md, /^### Dog play pant の切り出し（7 本）を YAMNet に通した結果/);
  assert.ok(!md.includes('最低 2 秒の方は無い'));
  assert.match(md, /の 2 通り。「犬」= /, '全部に塊そのまま の値があれば従来どおり 2 通りの説明（PLAYPANT_NARROW=1 の夜）');
  // うなり 3 本: 塊そのまま ≥0.3 は 1（0.6）、最低 2 秒は 2（0.5・0.7）。中央値 0.2 → 20%、wide 0.5 → 50%。上位 1 位の最頻は Growling・Dog・Speech 各 1 → 上 2 つ
  assert.match(md, /\| dog\(pp:growl\) \| 3 \| 1\/3（33%） \| 2\/3（67%） \| 20% \| 50% \| Growling 1・Dog 1 \|\n/);
  assert.match(md, /\| human\(pp\) \| 2 \| 1\/2（50%） \| 1\/2（50%） \| 40% \| 35% \| Speech 2 \|\n/, '2 本の中央値は上側（floor(0.5·2) 番目）');
  assert.match(md, /\| dog\(pp:mixed\) \| 2 \| 1\/2（50%） \| 1\/2（50%） \| 30% \| 45% \| Growling 1・Speech 1 \|\n/);
  assert.match(md, /\| 　混ざり: 犬の声同士 \| 1 \| 1\/1（100%） \| 1\/1（100%） \| 30% \| 45% \| Growling 1 \|\n/);
  assert.match(md, /\| 　混ざり: 人の声入り \| 1 \| 0\/1（0%） \| 0\/1（0%） \| 10% \| 20% \| Speech 1 \|\n/);
  // 読み方の行は最低 2 秒の値で: 人の声 2 本のうち 0.3 未満は 1（0.02）、犬の声 5 本のうち 0.3 未満は 2（0.1・0.2）
  assert.match(md, /今回: 人の声 1\/2 本が落ちる（50%）。犬の声（dog\(pp:\*\)）で 0\.3 未満に落ちるのは 2\/5 本（40%）/);
  assert.match(md, /<details><summary>切り出し 1 本ごと（7 本）<\/summary>/);
  assert.match(md, /\| P-05_000100\.wav \| dog\(pp:mixed\) \| うなり\+人の声 \| 1\.20 \| 10% \| 2\.00s 20% \| 15% \| Speech, Growling, Animal \| 900 \|/);
  // wide が無ければ（playpant-check の wide/ が無い古い run）その列は — で、読み方は塊そのままの値。しきい値を変えれば「犬」の数が変わる
  const noWide = rows.map(({ wide, ...x }) => x);
  const md2 = playpantYamnetReport(noWide, { threshold: 0.5 });
  assert.match(md2, /\*\*最低 2 秒の方は無い/);
  assert.match(md2, /\| dog\(pp:growl\) \| 3 \| 1\/3（33%） \| — \| 20% \| — \| Growling 1・Dog 1 \|\n/);
  assert.match(md2, /今回: 人の声 2\/2 本が落ちる（100%）。犬の声（dog\(pp:\*\)）で 0\.5 未満に落ちるのは 4\/5 本（80%）/);
  assert.match(md2, /\| P-01_000250\.wav \| dog\(pp:growl\) \| — \| 1\.20 \| 20% \| — \| 25% \| Growling, Dog, Animal \| 800 \|/);
  assert.equal(playpantYamnetReport([]), '');
});

test('Dog play pant の切り出しを YAMNet に通した表（2026-12-01）: 塊そのまま を通していない本（dog: null）は — で、本数・読み方・1 本ごとの表は最低 2 秒の値だけで出る。一部だけ通した夜はその本数を書く', async () => {
  const { playpantYamnetReport } = await import('../lab/report.mjs');
  const r = (file, category, wideDog, top, extra = {}) => ({ file, category, source: 'PlayPant', seconds: 1.2, dog: null, dogSum: null, dogTop: null, ms: null, top: null, wide: { seconds: 2, dog: wideDog, dogSum: Math.min(1, wideDog + 0.05), dogTop: top[0], ms: 900, top }, ...extra });
  const rows = [
    r('P-01_000250.wav', 'dog(pp:growl)', 0.5, ['Growling', 'Dog', 'Animal']), r('P-02_003000.wav', 'dog(pp:growl)', 0.1, ['Speech', 'Inside, small room', 'Dog']),
    r('P-01_010000.wav', 'human(pp)', 0.02, ['Speech', 'Female speech, woman speaking', 'Narration, monologue']),
    r('P-05_000100.wav', 'dog(pp:mixed)', 0.2, ['Speech', 'Growling', 'Animal'], { ppMix: 'うなり+人の声', ppCalls: 4 }),
  ];
  const md = playpantYamnetReport(rows);
  assert.match(md, /^### Dog play pant の切り出し（4 本）を YAMNet に通した結果/);
  assert.match(md, /塊そのまま（約 1〜2 秒、YAMNet 側でゼロ埋め）は通していない（— 。.*PLAYPANT_NARROW=1）。「犬」= 犬らしさ/);
  assert.ok(!md.includes('最低 2 秒の方は無い'));
  // 塊そのまま の列は —、最低 2 秒の列はそのまま
  assert.match(md, /\| dog\(pp:growl\) \| 2 \| — \| 1\/2（50%） \| — \| 50% \| Growling 1・Speech 1 \|\n/);
  assert.match(md, /\| human\(pp\) \| 1 \| — \| 0\/1（0%） \| — \| 2% \| Speech 1 \|\n/);
  assert.match(md, /\| 　混ざり: 人の声入り \| 1 \| — \| 0\/1（0%） \| — \| 20% \| Speech 1 \|\n/);
  assert.match(md, /\| 　混ざり: 犬の声同士 \| 0 \| — \| — \| — \| — \| — \|\n/);
  // 読み方の行は最低 2 秒の値: 人の声 1/1 が落ちる、犬の声 3 本のうち 0.3 未満は 2（0.1・0.2）
  assert.match(md, /今回: 人の声 1\/1 本が落ちる（100%）。犬の声（dog\(pp:\*\)）で 0\.3 未満に落ちるのは 2\/3 本（67%）/);
  assert.match(md, /\| P-05_000100\.wav \| dog\(pp:mixed\) \| うなり\+人の声 \| 1\.20 \| — \| 2\.00s 20% \| — \| Speech, Growling, Animal \| 900 \|/);
  // 一部だけ塊そのまま を通した（wide/ が無かった本）なら、その本数を書き、その本は塊そのまま の値で読む
  const part = [...rows, { file: 'P-09_000500.wav', category: 'dog(pp:bark)', source: 'PlayPant', seconds: 1.5, dog: 0.9, dogSum: 0.95, dogTop: 'Dog', ms: 800, top: ['Dog', 'Animal', 'Bark'] }];
  const md2 = playpantYamnetReport(part);
  assert.match(md2, /は最低 2 秒の方が無い 1 本だけ通した（他は —）。/);
  assert.match(md2, /\| dog\(pp:bark\) \| 1 \| 1\/1（100%） \| — \| 90% \| — \| Dog 1 \|\n/);
  assert.match(md2, /\| P-09_000500\.wav \| dog\(pp:bark\) \| — \| 1\.50 \| 90% \| — \| 95% \| Dog, Animal, Bark \| 800 \|/);
});
