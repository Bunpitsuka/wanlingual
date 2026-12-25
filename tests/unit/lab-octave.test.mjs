// 声 1 回の f0 の「オクターブ飛び」の直し候補（tests/lab/octave.mjs）の単体テスト。合成音と fixtures だけ、ネット不要。本体は触っていない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pitch, analyzeSamples } from '../../app/js/features.js';
import { alignOctaves, medianHigh, medianOctaveAware, pitchPair, pitchShortLag, eventF0Variants, octaveOfCluster, octaveCompare, octaveReport, VARIANTS } from '../lab/octave.mjs';

const SR = 44100, WIN = 2048;
function wav(path) {
  const b = readFileSync(new URL(path, import.meta.url));
  const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22);
  let off = 12; while (b.toString('ascii', off, off + 4) !== 'data') off += 8 + b.readUInt32LE(off + 4);
  const len = b.readUInt32LE(off + 4) / 2 / ch, x = new Float32Array(len);
  for (let i = 0; i < len; i++) x[i] = b.readInt16LE(off + 8 + i * 2 * ch) / 32768;
  return { x, sr };
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a / b - 1) < tol, `${msg}: ${a} vs ${b}`);

test('alignOctaves: 12-24 の実例 [686, 184] は同数なので高い方にそろう、[833, 221, 223, 689] は多数派（221・223）なら 833 が下がり、高い方なら 221・223 が上がる。オクターブの関係に無い pick（689）はそのまま', () => {
  assert.deepEqual(alignOctaves([686, 184]).map(Math.round), [686, 736]);
  assert.deepEqual(alignOctaves([686, 184], { prefer: 'high' }).map(Math.round), [686, 736]);
  assert.deepEqual(alignOctaves([833, 221, 223, 689]).map(Math.round), [208, 221, 223, 689]);
  assert.deepEqual(alignOctaves([833, 221, 223, 689], { prefer: 'high' }).map(Math.round), [833, 884, 892, 689]);
  // そろっている pick・1 つだけ・0 はそのまま／捨てる
  assert.deepEqual(alignOctaves([600, 610, 590]), [600, 610, 590]);
  assert.deepEqual(alignOctaves([500]), [500]);
  assert.deepEqual(alignOctaves([0, 500, 0]), [500]);
});

test('medianHigh: 偶数個なら真ん中 2 値の大きい方、奇数個は普通の中央値、空は 0', () => {
  assert.equal(medianHigh([184, 686]), 686);
  assert.equal(medianHigh([833, 221, 223, 689]), 689);
  assert.equal(medianHigh([3, 1, 2]), 2);
  assert.equal(medianHigh([]), 0);
});

test('medianOctaveAware（D／D′）: 偶数個で真ん中 2 値が割れているときだけ大きい方。[184 686] は D・D′ とも 686、[221 223 689 833] の真ん中 223・689 は 3.09 倍（1 と 2 オクターブの間）なので D は平均 456 のまま・D′ は 689。近い 2 値・奇数個・空は本体と同じ', () => {
  assert.equal(medianOctaveAware([686, 184]), 686);
  assert.equal(medianOctaveAware([686, 184], { mode: 'far' }), 686);
  assert.equal(medianOctaveAware([833, 221, 223, 689]), 456);
  assert.equal(medianOctaveAware([833, 221, 223, 689], { mode: 'far' }), 689);
  // ちょうど 2 倍・4 倍・1.9 倍（2 倍 ± 11% の中）は D でも取る、1.5 倍は D・D′ とも平均（1.8 倍未満）、2.5 倍（1 と 2 オクターブの間）は D′ だけ
  assert.equal(medianOctaveAware([300, 600]), 600);
  assert.equal(medianOctaveAware([150, 600]), 600);
  assert.equal(medianOctaveAware([400, 760]), 760);
  assert.equal(medianOctaveAware([400, 600]), 500);
  assert.equal(medianOctaveAware([400, 600], { mode: 'far' }), 500);
  assert.equal(medianOctaveAware([400, 1000]), 700);
  assert.equal(medianOctaveAware([400, 1000], { mode: 'far' }), 1000);
  // 近い 2 値は平均（本体と同じ）、奇数個は真ん中、空は 0
  assert.equal(medianOctaveAware([600, 610]), 605);
  assert.equal(medianOctaveAware([3, 1, 2]), 2);
  assert.equal(medianOctaveAware([184, 686, 690]), 686);
  assert.equal(medianOctaveAware([]), 0);
});

test('pitchShortLag: 2 倍の周期が少し勝つ音（400 Hz に 200 Hz を 15% 混ぜる）で本体 pitch() は 1〜2 オクターブ下（この作業環境では 100 Hz）、最短 lag は 400 Hz。純音・無音は本体と同じ', () => {
  const x = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) x[i] = Math.sin(2 * Math.PI * 400 * i / SR) + 0.15 * Math.sin(2 * Math.PI * 200 * i / SR);
  const base = pitch(x, SR), ratio = 400 / base;
  assert.ok(Math.abs(ratio - 2) < 0.06 || Math.abs(ratio - 4) < 0.12, `本体はオクターブ下: ${base}`);
  near(pitchShortLag(x, SR), 400, 0.03, '最短 lag');
  const pure = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) pure[i] = Math.sin(2 * Math.PI * 420 * i / SR);
  near(pitchShortLag(pure, SR), pitch(pure, SR), 0.001, '純音は同じ');
  assert.equal(pitchShortLag(new Float32Array(WIN), SR), 0);
  // ratio を 1 にすれば「最大の局所最大」＝本体と同じ
  near(pitchShortLag(x, SR, { ratio: 1 }), pitch(x, SR), 0.001, 'ratio 1');
  // pitchPair の base は本体 pitch() と同じ値（自己相関 1 回で両方を出す）
  for (const s of [x, pure]) { const p = pitchPair(s, SR); assert.equal(p.base, pitch(s, SR)); assert.equal(p.short, pitchShortLag(s, SR)); }
  assert.deepEqual(pitchPair(new Float32Array(WIN), SR), { base: 0, short: 0 });
});

test('eventF0Variants: base は本体と同じ中央値（偶数個なら平均）、A／A′／B／C／D／D′ はそれぞれの決め方。pick が 1 つなら全部同じ', () => {
  const v = eventF0Variants([686, 184], [686, 685]);
  assert.equal(Math.round(v.base), 435);
  assert.equal(Math.round(v.A), 711);
  assert.equal(Math.round(v['A′']), 711);
  assert.equal(v.B, 686);
  assert.equal(Math.round(v.C), 686);
  assert.equal(v.D, 686); assert.equal(v['D′'], 686);
  const w = eventF0Variants([833, 221, 223, 689], [833, 884, 892, 689]);
  assert.equal(w.base, 456); assert.equal(w.D, 456); assert.equal(w['D′'], 689); assert.equal(w.B, 689);
  const one = eventF0Variants([500], [500]);
  for (const k of VARIANTS) assert.equal(one[k], 500, k);
  const none = eventF0Variants([], []);
  for (const k of VARIANTS) assert.equal(none[k], 0, k);
});

test('octaveOfCluster: fixtures bark4 の声ごとの base f0 は本体 events[].f0 と同じ（0.1 Hz 以内）、塊の base f0 は feats.f0、A／A′／B／C／D／D′ でも 1 位は同じ（オクターブの割れが無い合成音）', () => {
  const { x, sr } = wav('../fixtures/bark4.wav');
  const a = analyzeSamples(x, sr), o = octaveOfCluster(x, sr);
  assert.equal(o.n, a.feats.n);
  assert.equal(o.events.length, a.events.length);
  a.events.forEach((e, i) => assert.ok(Math.abs(o.events[i].f0.base - e.f0) < 0.1, `声 ${i}: ${o.events[i].f0.base} vs ${e.f0}`));
  assert.ok(Math.abs(o.f0.base - a.feats.f0) < 0.1);
  for (const k of VARIANTS) { assert.equal(o.top[k], o.top.base, k); near(o.f0[k], o.f0.base, 0.03, k); }
  assert.ok(o.margin.base > 0 && o.topP.base > 0);
});

test('octaveCompare: 44.1 kHz なら相手は 48 kHz、48 kHz なら 44.1 kHz。bark4 は sr を変えても 7 案とも 1 位が同じ', () => {
  const { x, sr } = wav('../fixtures/bark4.wav');
  const c = octaveCompare(x, sr);
  assert.equal(c.sr, 44100); assert.equal(c.to, 48000);
  for (const k of VARIANTS) assert.equal(c.up.top[k], c.at.top[k], k);
  assert.equal(octaveCompare(new Float32Array(4800).fill(0), 48000).to, 44100);
});

test('octaveReport: 表に 7 案の行と「1 位が動いた塊」の一覧が出る。oct の無い項目・空の group は数えない', () => {
  const { x, sr } = wav('../fixtures/bark4.wav');
  const ok = { label: 'bark4 @0.00', oct: octaveCompare(x, sr) };
  // 12-24 の実例を模した「1 回だけの塊」: 44.1 kHz では 遊ぼう、48 kHz では 威嚇（base）、A′ と C では両方 遊ぼう
  const mk = (f0, topK) => ({ n: 1, events: [{ picks: [686, 184], picksC: [686, 685], f0: { base: 435, A: 711, 'A′': 711, B: 686, C: 686, D: 686, 'D′': 686 } }], f0: Object.fromEntries(VARIANTS.map(v => [v, f0[v]])), top: Object.fromEntries(VARIANTS.map(v => [v, topK[v]])), topP: Object.fromEntries(VARIANTS.map(v => [v, 0.34])), margin: Object.fromEntries(VARIANTS.map(v => [v, 0.13])) });
  const fake = { label: '3-170015-A-0 @0.99', oct: { sr: 44100, to: 48000, at: mk({ base: 435, A: 711, 'A′': 711, B: 686, C: 685, D: 686, 'D′': 686 }, { base: 'play', A: 'play', 'A′': 'play', B: 'play', C: 'play', D: 'play', 'D′': 'play' }), up: mk({ base: 184, A: 184, 'A′': 734, B: 184, C: 686, D: 184, 'D′': 184 }, { base: 'threat', A: 'threat', 'A′': 'play', B: 'threat', C: 'play', D: 'threat', 'D′': 'threat' }) } };
  const { md, result } = octaveReport([{ name: 'テスト', items: [ok, fake, { label: 'x', oct: null }] }, { name: '空', items: [] }]);
  assert.match(md, /オクターブ飛び/);
  for (const v of VARIANTS) assert.ok(md.includes(`| ${v === 'base' ? 'いま' : v}`), v);
  assert.match(md, /3-170015-A-0 @0\.99/);
  assert.doesNotMatch(md, /\*\*空\*\*/);
  const r = result['テスト'];
  assert.equal(r.base.clusters, 2);
  assert.equal(r.base.flipped, 1); assert.equal(r.base.flippedWide, 1);
  assert.equal(r['A′'].flipped, 0); assert.equal(r.C.flipped, 0); assert.equal(r.B.flipped, 1); assert.equal(r.D.flipped, 1); assert.equal(r['D′'].changed, 0);
  assert.equal(r.A.changed, 0);
  assert.equal(octaveReport([{ name: 'なし', items: [{ label: 'x' }] }]).md, '');
});
