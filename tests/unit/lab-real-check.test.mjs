// 正解ラベル付きの本物の犬を測る tests/lab/real-check.mjs の単体テスト（2026-12-28）。本物のラベルはまだ 0 件なので、
// fixtures（bark4・mic10s・howl）の特徴量から作った偽のラベル 10 件で「読める・数える・表が出る」ことだけ固定する。ネット不要。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { analyzeSamples } from '../../app/js/features.js';
import { rules, predict, top, CATS } from '../../app/js/classify.js';
import { exportJSON } from '../../app/js/store.js';
import { readWav } from '../lab/wav.mjs';
import { howlTerm } from '../lab/howlrule.mjs';
import { loadLabeled, quantile, ruleOnly, appPred, leaveOneOut, confusion, bySrc, featureByLabel, howlCheck, growlCheck, stageOf, realCheckReport, MIN_TENTATIVE, MIN_RECORD, labelOfDir, listRecordings, sampleFromAudio, loadRecordings, recordingsReport, resolveInputs, runCli, c3Of, c3z, MFCC, C3_BASE, acPeakOf, acPeakByLabel, AC_BASE } from '../lab/real-check.mjs';
import { toneOfEvents } from '../lab/growl.mjs';
import { resampleTo16k, YAMNET_SR } from '../../app/lab/yamnet.js';
import { mfccOfEvents } from '../../tools/mfcc-bench.mjs';

const fx = f => { const { x, sr } = readWav(new URL(`../fixtures/${f}.wav`, import.meta.url).pathname); return analyzeSamples(x, sr).feats; };
const F = { bark4: fx('bark4'), mic10s: fx('mic10s'), howl: fx('howl') };

/** fixtures の特徴量を少しずつずらした偽のラベル 10 件（アプリの「学習データをコピー」と同じ形）。label は 6 つ全部が 1 回以上出るように */
function fakeSamples() {
  const base = [F.bark4, F.mic10s, F.howl];
  const labels = ['alarm', 'play', 'lonely', 'demand', 'excited', 'threat', 'alarm', 'play', 'lonely', 'alarm'];
  return labels.map((label, i) => {
    const b = base[i % 3], k = 1 + (i - 5) * 0.03;
    const f = { ...b, dur: b.dur * k, gap: b.gap * k, f0: b.f0 * (2 - k), cent: b.cent * k, lvlDrop: (b.lvlDrop ?? 0) + (label === 'lonely' ? 4 : 0) };
    return { t: 1_700_000_000_000 + i * 60_000, label, pred: top(rules(f)).k, f, src: i % 4 === 3 ? 'file' : 'mic' };
  });
}
const text = () => exportJSON('ポチ', fakeSamples());

test('loadLabeled: exportJSON の JSON を読み、label が 6 つ以外・特徴量が欠けた件は捨て、src は mic／file に寄せる（犬の名前は使わない）', () => {
  const s = loadLabeled(text(), { name: 'fake' });
  assert.equal(s.length, 10);
  assert.deepEqual(s.map(x => x.src).filter(x => x === 'file').length, 2);
  assert.ok(s.every(x => x.name === 'fake' && CATS.some(c => c.k === x.label) && typeof x.f.n === 'number'));
  const broken = JSON.parse(text());
  broken.samples.push({ t: 1, label: 'happy', pred: 'play', f: F.bark4, src: 'mic' });          // 知らない label
  broken.samples.push({ t: 2, label: 'play', pred: 'play', f: { n: 2, dur: 0.1 }, src: 'mic' }); // 特徴量が欠けている
  broken.samples.push({ t: 3, label: 'play', pred: 'nope', f: F.bark4 });                        // pred が変・src 無し → pred null・mic
  const s2 = loadLabeled(JSON.stringify(broken));
  assert.equal(s2.length, 11);
  assert.equal(s2[10].pred, null); assert.equal(s2[10].src, 'mic');
  assert.deepEqual(loadLabeled(JSON.stringify(fakeSamples())).length, 10, '配列そのままでも読める（importJSON と同じ）');
});

test('quantile: 中央値・25–75% は線形補間、空なら NaN', () => {
  assert.equal(quantile([3, 1, 2], 0.5), 2);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.25), 2);
  assert.ok(Number.isNaN(quantile([], 0.5)));
});

test('順 0: ルールのみ・アプリの pred・leave-one-out の的中数と 6×6・src 別が食い違わない。残りが 3 件未満なら leave-one-out はルールのみと同じ', () => {
  const s = loadLabeled(text());
  const a = ruleOnly(s), a2 = appPred(s), b = leaveOneOut(s);
  assert.equal(a.n, 10); assert.equal(a2.n, 10); assert.equal(b.n, 10);
  assert.equal(a.hits, a2.hits, '偽データの pred はルールの 1 位で作ったので (a) と (a′) は同じ');
  for (const r of [a, b]) {
    const m = confusion(r.rows);
    const total = CATS.reduce((p, c) => p + CATS.reduce((q, d) => q + m[c.k][d.k], 0), 0), diag = CATS.reduce((p, c) => p + m[c.k][c.k], 0);
    assert.equal(total, r.n); assert.equal(diag, r.hits);
    const src = bySrc(r.rows);
    assert.equal(src.mic.n + src.file.n, r.n); assert.equal(src.mic.hits + src.file.hits, r.hits);
    assert.ok(r.rate >= 0 && r.rate <= 1);
  }
  // leave-one-out は本体 predict() そのもの: 1 件目を抜いた残り 9 件で predict した 1 位と一致
  const rest = s.slice(1).map(r => ({ label: r.label, f: r.f }));
  assert.equal(b.rows[0].pred, top(predict(s[0].f, rest)).k);
  // 3 件なら残りは 2 件 → kNN は効かずルールのみと同じ
  const three = s.slice(0, 3);
  assert.deepEqual(leaveOneOut(three).rows.map(r => r.pred), ruleOnly(three).rows.map(r => r.pred));
});

test('順 1: howl.wav（865 ms）は howl > 0、bark4・mic10s は 0。C の副作用（howl = 0 で 1 位が変わる件）は 0。合成の遠吠え（2.0 秒・300 Hz）を さみしい で教えた 1 件は C で当たる', () => {
  const s = loadLabeled(text());
  const h = howlCheck(s);
  assert.equal(h.rows.length, 10);
  assert.ok(h.long.length >= 1 && h.long.every(r => r.howl > 0));
  assert.equal(h.sideEffects, 0);
  assert.ok(Math.abs(h.rows[0].howl - howlTerm(F.bark4)) < 1e-12 && h.rows[0].howl === 0);
  const howlF = { n: 1, dur: 2.0, gap: 0, f0: 300, cent: 1011, gapCv: 1, durCv: 0, lvlDrop: 0 };   // plan 設計メモ 10 (f) 4 の合成の遠吠え
  const h2 = howlCheck([{ label: 'lonely', pred: null, f: howlF, src: 'mic' }]);
  assert.equal(h2.long.length, 1); assert.equal(h2.long[0].base, 'threat'); assert.equal(h2.long[0].C, 'lonely');
  assert.equal(h2.longHitsNow, 0); assert.equal(h2.longHitsC, 1);
});

test('順 2〜4: 威嚇 の件の f0 と 1 位、label 別の lvlDrop（さみしい は +4 dB で 3 dB 超 100%）・gapCv', () => {
  const s = loadLabeled(text());
  const g = growlCheck(s);
  assert.equal(g.rows.length, 1);
  const g2 = growlCheck([{ label: 'threat', pred: null, f: { n: 3, dur: 0.3, gap: 0.4, f0: 140, cent: 900, gapCv: 0.5, durCv: 0.1 }, src: 'mic' }]);
  assert.equal(g2.low.length, 1); assert.equal(g2.lowToAlarm, g2.rows[0].base === 'alarm' ? 1 : 0);
  const ld = featureByLabel(s, 'lvlDrop', { thr: 3, fallback: 0 });
  assert.equal(ld.lonely.n, 2); assert.equal(ld.lonely.over, 1);
  assert.ok(ld.alarm.over < 1 && ld.alarm.n === 3);
  const gc = featureByLabel(s.filter(x => x.f.n >= 3), 'gapCv');
  assert.ok(Object.values(gc).every(d => Number.isFinite(d.med) && d.n >= 1));
  assert.equal(featureByLabel([], 'dur').alarm, undefined);
});

test('realCheckReport: 偽の 10 件で順 0〜4 の見出しと「仮の数字」が出る。0 件なら 1 行。stageOf は 10・20 件で変わる', () => {
  const s = loadLabeled(text(), { name: 'fake' });
  const md = realCheckReport(s, { files: ['fake.json'] });
  for (const h of ['順 0', '順 1', '順 2', '順 3', '順 4', '(a) ルールのみ', 'leave-one-out', '正解 \\ 判定', 'fake.json']) assert.ok(md.includes(h), h);
  assert.ok(md.includes('仮の数字') && !md.includes('ポチ'), '10 件は仮、犬の名前は表に出さない');
  assert.ok(realCheckReport([]).includes('0 件'));
  assert.ok(stageOf(MIN_TENTATIVE - 1).includes('向きを見るだけ') && stageOf(MIN_TENTATIVE).includes('仮') && stageOf(MIN_RECORD).includes('記録'));
});

test('CLI: JSON を渡すと表が出る。無ければ「まだ 0 件」で 0 終了', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-real-'));
  const file = path.join(dir, 'fake.json');
  fs.writeFileSync(file, text());
  const script = new URL('../lab/real-check.mjs', import.meta.url).pathname;
  const out = execFileSync(process.execPath, [script, file], { encoding: 'utf8' });
  assert.ok(out.includes('順 0') && out.includes('fake.json'));
  // 引数なし → tests/real/*.json（gitignore）。無ければ「まだ 0 件」、置いてあればその表
  const empty = execFileSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  assert.ok(empty.includes('まだ 0 件') || empty.includes('順 0'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 録音ファイルの口（2026-12-29）: fixtures を仮の <気持ち>/ フォルダに置いて、JSON と同じ形の件になることを固定。Chromium は使わない（m4a の変換は convert: false で「未変換」のまま） ----
const FIX = f => new URL(`../fixtures/${f}.wav`, import.meta.url).pathname;
/** 一時フォルダに tests/real と同じ並び: 警戒/bark4.wav・さみしい/howl.wav・alarm/mic10s.wav（英語キーのフォルダ）・要求/silence.wav（0 回）・ほか/bark4.wav（気持ちでない → 飛ばす）・遊ぼう/x.m4a（偽、未変換） */
function realDir({ m4a = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-realdir-'));
  for (const [d, f] of [['警戒', 'bark4'], ['さみしい', 'howl'], ['alarm', 'mic10s'], ['要求', 'silence'], ['ほか', 'bark4']]) { fs.mkdirSync(path.join(dir, d)); fs.copyFileSync(FIX(f), path.join(dir, d, `${f}.wav`)); }
  if (m4a) { fs.mkdirSync(path.join(dir, '遊ぼう')); fs.writeFileSync(path.join(dir, '遊ぼう', 'x.m4a'), Buffer.alloc(64)); }
  return dir;
}

test('録音: フォルダ名は日本語の気持ちと英語キーの両方を受け、それ以外は null', () => {
  assert.equal(labelOfDir('警戒'), 'alarm'); assert.equal(labelOfDir('さみしい'), 'lonely'); assert.equal(labelOfDir('excited'), 'excited'); assert.equal(labelOfDir(' 遊ぼう '), 'play');
  assert.equal(labelOfDir('ほか'), null); assert.equal(labelOfDir('happy'), null); assert.equal(labelOfDir(''), null);
});

test('録音: listRecordings は <気持ち>/ の音声だけ列挙（気持ちでないフォルダは飛ばす）、変換済みの .wav が隣にあれば m4a と 1 本に数える。loadRecordings は 1 回以上を件・0 回を zeros・.wav 無しを pending に', () => {
  const dir = realDir();
  const es = listRecordings(dir);
  assert.deepEqual(es.map(e => e.name), ['alarm/mic10s.wav', 'さみしい/howl.wav', '要求/silence.wav', '警戒/bark4.wav', '遊ぼう/x.m4a']);
  assert.deepEqual(es.map(e => e.label), ['alarm', 'lonely', 'demand', 'alarm', 'play']);
  assert.equal(es.find(e => e.name.endsWith('x.m4a')).wav, null, 'm4a はまだ .wav が無い');
  // 変換済みの x.wav を隣に置く → m4a の行が wav を指し、本数は増えない
  fs.copyFileSync(FIX('bark4'), path.join(dir, '遊ぼう', 'x.wav'));
  const es2 = listRecordings(dir);
  assert.equal(es2.length, 5); assert.ok(es2.find(e => e.name.endsWith('x.m4a')).wav.endsWith('x.wav'));
  const r = loadRecordings(es);
  assert.equal(r.samples.length, 3); assert.equal(r.zeros.length, 1); assert.equal(r.pending.length, 1); assert.equal(r.broken.length, 0);
  assert.equal(r.zeros[0].name, '要求/silence.wav'); assert.equal(r.zeros[0].hint, 'quiet'); assert.equal(r.zeros[0].label, 'demand');
  for (const s of r.samples) { assert.equal(s.src, 'file'); assert.equal(s.pred, null); assert.equal(s.t, null); assert.equal(s.sr, 44100); assert.ok(s.f.n >= 1 && Number.isFinite(s.f.lvlDrop)); }
  // 件の特徴量は本体 analyzeSamples() そのもの（2 段目なし）
  const howl = r.samples.find(s => s.name === 'さみしい/howl.wav');
  assert.deepEqual(howl.f, F.howl); assert.equal(howl.label, 'lonely'); assert.equal(howl.seconds, 2);
  // 読めない本は broken（RIFF でない .wav）
  fs.writeFileSync(path.join(dir, '警戒', 'bad.wav'), Buffer.from('nope'));
  assert.equal(loadRecordings(listRecordings(dir)).broken.length, 1);
  assert.deepEqual(listRecordings(path.join(dir, 'nothing-here')), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('録音: sampleFromAudio は 0 回で zero（音が大きいのに切れ目なし → continuous、小さい → quiet）、1 回以上で件', () => {
  const sr = 44100;
  const quiet = new Float32Array(sr * 2);                                              // 無音 → quiet
  assert.equal(sampleFromAudio({ x: quiet, sr }, 'demand', 'q').hint, 'quiet');
  const cont = Float32Array.from({ length: sr * 2 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 420 * i / sr)); // 鳴きっぱなし（2 秒ずっと 420 Hz）→ 切れ目なし
  const c = sampleFromAudio({ x: cont, sr }, 'lonely', 'c');
  assert.equal(c.zero, true); assert.equal(c.hint, 'continuous'); assert.ok(c.peakDb > -34);
  const s = sampleFromAudio(readWav(FIX('bark4')), 'alarm', '警戒/bark4.wav');
  assert.equal(s.zero, undefined); assert.equal(s.f.n, 4); assert.equal(s.src, 'file');
});

test('録音: recordingsReport は 1 本 1 行の表（✓ はルールの 1 位 ＝ 正解）、0 回・未変換・読めない本の行。realCheckReport に recordings を渡すと冒頭に出て、件は順 0 以降に混ざる', () => {
  const dir = realDir();
  const rec = loadRecordings(listRecordings(dir));
  const md = recordingsReport(rec);
  for (const h of ['録音ファイル', '| さみしい/howl.wav | さみしい | 44100 | 2 秒 | 1 |', 'さみしい ✓', '0 回', '要求/silence.wav', '小さい', '未変換', '遊ぼう/x.m4a']) assert.ok(md.includes(h), h);
  assert.equal(recordingsReport({}), '');
  const full = realCheckReport(rec.samples, { files: ['録音 5 本'], recordings: rec });
  assert.ok(full.indexOf('録音ファイル') < full.indexOf('順 0'));
  assert.ok(full.includes('録音 3 本') && full.includes('file 3') && full.includes('向きを見るだけ'));
  // JSON の件と混ぜても (a′) は JSON の件だけ、src 別の file は JSON の file + 録音
  const mixed = [...loadLabeled(text(), { name: 'fake' }), ...rec.samples];
  const a2 = appPred(mixed), a = ruleOnly(mixed);
  assert.equal(a2.n, 10); assert.equal(a.n, 13); assert.equal(bySrc(a.rows).file.n, 2 + 3);
  assert.ok(realCheckReport(mixed, { files: ['fake.json', '録音 5 本'], recordings: rec }).includes('JSON: fake、録音 3 本'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('録音: resolveInputs は フォルダ・JSON・<気持ち>/x.wav を受け、runCli（convert なし）は表を返す。既定の tests/real が無ければ null', async () => {
  const dir = realDir({ m4a: false });
  const json = path.join(dir, 'fake.json'); fs.writeFileSync(json, text());
  const { jsons, entries } = resolveInputs([dir], dir);
  assert.deepEqual(jsons, [json]); assert.equal(entries.length, 4);
  const one = resolveInputs([path.join(dir, '警戒', 'bark4.wav'), path.join(dir, 'ほか', 'bark4.wav')], dir);
  assert.equal(one.entries.length, 1, '親フォルダが気持ちでない .wav は飛ばす'); assert.equal(one.entries[0].label, 'alarm');
  const r = await runCli([dir], { realDir: dir, convert: false });
  assert.equal(r.samples.length, 13); assert.equal(r.rec.zeros.length, 1);
  assert.ok(r.md.includes('fake.json') && r.md.includes('録音 4 本') && r.md.includes('順 4'));
  assert.equal(await runCli([], { realDir: path.join(dir, 'none'), convert: false }), null);
  // CLI からも: フォルダを渡すと録音の表が出る（Chromium は要らない。.wav だけ）
  const script = new URL('../lab/real-check.mjs', import.meta.url).pathname;
  const out = execFileSync(process.execPath, [script, dir], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  assert.ok(out.includes('録音ファイル') && out.includes('警戒/bark4.wav'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 順 3 (b) の c3（2026-12-30）: 録音の件にだけ MFCC c3（16 kHz）が付く。出し方は lab-yamnet の features-check.mjs と同じ（16 kHz・frame 512 / hop 128・声のフレームだけ） ----
test('録音: 件に c3（16 kHz）が付き、features-check と同じ出し方（resampleTo16k → mfccOfEvents 512/128）と一致。f は本体の feats のまま（8 つ、c3 は入れない）。声のフレームが無ければ null', () => {
  assert.deepEqual(MFCC, { sr: YAMNET_SR, frame: 512, hop: 128, coef: 3 });
  for (const [f, label] of [['bark4', 'alarm'], ['howl', 'lonely'], ['mic10s', 'alarm']]) {
    const { x, sr } = readWav(FIX(f));
    const a = analyzeSamples(x, sr);
    const s = sampleFromAudio({ x, sr }, label, `${label}/${f}.wav`);
    const m = mfccOfEvents(resampleTo16k(x, sr), YAMNET_SR, a.events, { frame: 512, hop: 128 });
    assert.ok(m.frames > 0);
    assert.equal(s.c3, +m.mean[3].toFixed(2), f);
    assert.deepEqual(s.f, a.feats, 'f は本体の feats そのもの（c3 は外）');
    assert.ok(!('c3' in s.f));
  }
  // 44.1 kHz のまま出した c3 とは違う値（16 kHz に落としてから、が効いている。accuracy.md 11-19: sr で 5 前後動く）
  const { x, sr } = readWav(FIX('bark4'));
  const raw = mfccOfEvents(x, sr, analyzeSamples(x, sr).events, {}).mean[3];
  assert.ok(Math.abs(raw - sampleFromAudio({ x, sr }, 'alarm').c3) > 2);
  // 声が無い events → null（0 回の本は件にならないので通常は通らない道）
  assert.equal(c3Of(x, sr, []), null);
  // z は吠えの基準 −6.1±2.3 から
  assert.equal(c3z(C3_BASE.mean), 0); assert.ok(Math.abs(c3z(C3_BASE.mean + C3_BASE.sd) - 1) < 1e-12); assert.equal(c3z(null), null); assert.equal(c3z(undefined), null);
});

test('録音: 表に c3 の列（z 付き）と、順 3 に label 別の c3 の表が出る。JSON の件だけなら「録音が要る」の 1 行', () => {
  const dir = realDir({ m4a: false });
  const rec = loadRecordings(listRecordings(dir));
  const md = recordingsReport(rec);
  assert.ok(md.includes('| c3（16k） |'));
  assert.ok(md.includes('| さみしい/howl.wav | さみしい | 44100 | 2 秒 | 1 | 865 | — | 419 | 0.0 | -8.4（−1.0σ） | 1.00 | さみしい ✓ |'), md);   // howl.wav の c3（16 kHz、512/128）は −8.4、acPeak 0.997 → 1.00
  assert.ok(md.includes('| 警戒/bark4.wav | 警戒 | 44100 | 2.82 秒 | 4 | 122 | 308 | 656 | 0.1 | -3.6（+1.1σ） |'), md);        // 11-19 の −2.9 は 1024/256 のときの値
  const full = realCheckReport(rec.samples, { files: ['録音 4 本'], recordings: rec });
  assert.ok(full.includes('(b) label 別の c3（16 kHz、録音 3 本') && full.includes('| 警戒 |') && full.includes('向きだけ'));
  const jsonOnly = realCheckReport(loadLabeled(text(), { name: 'fake' }), { files: ['fake.json'] });
  assert.ok(jsonOnly.includes('(b) MFCC c3 は録音が要る') && !jsonOnly.includes('label 別の c3'));
  // JSON と混ぜても c3 の表は録音の件だけで数える
  const mixed = realCheckReport([...loadLabeled(text(), { name: 'fake' }), ...rec.samples], { files: ['fake.json', '録音 4 本'], recordings: rec });
  assert.ok(mixed.includes('録音 3 本。吠えの基準'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 順 2 (b) の acPeak（2026-12-31）: 録音の件にだけ「ざらつき」acPeak が付く。出し方は lab-yamnet の growl.mjs toneOfEvents と同じ（本体と同じ窓、声ごとの中央値） ----
test('録音: 件に acPeak が付き、growl.mjs の toneOfEvents().acPeak と一致（0〜1、合成の fixtures は 0.98 前後）。f には入れない。声が無ければ null', () => {
  assert.deepEqual(AC_BASE, { bark: { med: 0.75, q1: 0.59, q3: 0.86 }, growl: 0.43, thr: 0.5 });
  for (const [f, label] of [['bark4', 'alarm'], ['howl', 'lonely'], ['mic10s', 'alarm']]) {
    const { x, sr } = readWav(FIX(f));
    const a = analyzeSamples(x, sr);
    const s = sampleFromAudio({ x, sr }, label, `${label}/${f}.wav`);
    assert.equal(s.acPeak, toneOfEvents(x, sr, a).acPeak, f);
    assert.ok(s.acPeak > 0.9 && s.acPeak <= 1.01, `${f}: ${s.acPeak}`);   // 合成音は周期がはっきりしているので本物の吠え 0.75 より高い
    assert.deepEqual(s.f, a.feats, 'f は本体の feats そのもの（acPeak は外）');
    assert.ok(!('acPeak' in s.f));
  }
  const { x, sr } = readWav(FIX('silence'));
  assert.equal(acPeakOf(x, sr, analyzeSamples(x, sr)), null);
  // label 別: 録音の件だけ数え、under は thr 未満の割合
  const fake = [{ label: 'threat', acPeak: 0.4 }, { label: 'threat', acPeak: 0.6 }, { label: 'alarm', acPeak: 0.8 }, { label: 'alarm' }];
  const r = acPeakByLabel(fake);
  assert.equal(r.n, 3);
  assert.equal(r.byLabel.threat.n, 2); assert.equal(r.byLabel.threat.med, 0.5); assert.equal(r.byLabel.threat.under, 0.5);
  assert.equal(r.byLabel.alarm.n, 1); assert.equal(r.byLabel.alarm.under, 0);
  assert.ok(!r.byLabel.play);
  assert.deepEqual(acPeakByLabel(fakeSamples()), { n: 0, byLabel: {} });
});

test('録音: 表に acPeak の列と、順 2 に label 別の acPeak の表が出る。JSON の件だけなら「録音が要る」の 1 行', () => {
  const dir = realDir({ m4a: false });
  const rec = loadRecordings(listRecordings(dir));
  const md = recordingsReport(rec);
  assert.ok(md.includes('| acPeak | ルールの 1 位 |') && md.includes('acPeak は「ざらつき」'));
  assert.ok(md.includes('| 警戒/bark4.wav | 警戒 | 44100 | 2.82 秒 | 4 | 122 | 308 | 656 | 0.1 | -3.6（+1.1σ） | 0.98 | '), md);
  const full = realCheckReport(rec.samples, { files: ['録音 4 本'], recordings: rec });
  assert.ok(full.includes('(b) label 別の acPeak（録音 3 本') && full.includes('| 警戒 | 0.98（0.98–0.98、n=2） | 0% |') && full.includes('向きだけ（5 本から）'), full);
  assert.ok(full.indexOf('label 別の acPeak') < full.indexOf('#### 順 3'), '順 2 の中に出る');
  const jsonOnly = realCheckReport(loadLabeled(text(), { name: 'fake' }), { files: ['fake.json'] });
  assert.ok(jsonOnly.includes('(b) 「ざらつき」acPeak は録音が要る') && !jsonOnly.includes('label 別の acPeak'));
  // JSON と混ぜても acPeak の表は録音の件だけで数える
  const mixed = realCheckReport([...loadLabeled(text(), { name: 'fake' }), ...rec.samples], { files: ['fake.json', '録音 4 本'], recordings: rec });
  assert.ok(mixed.includes('(b) label 別の acPeak（録音 3 本'));
  fs.rmSync(dir, { recursive: true, force: true });
});
