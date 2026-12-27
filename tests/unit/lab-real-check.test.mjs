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
import { loadLabeled, quantile, ruleOnly, appPred, leaveOneOut, confusion, bySrc, featureByLabel, howlCheck, growlCheck, stageOf, realCheckReport, MIN_TENTATIVE, MIN_RECORD } from '../lab/real-check.mjs';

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
