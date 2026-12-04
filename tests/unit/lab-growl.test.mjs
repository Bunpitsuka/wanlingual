// うなり を拾う数字の下調べ（tests/lab/growl.mjs）の単体テスト。合成音と fixtures だけ、ネット不要。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pitch, analyzeSamples } from '../../app/js/features.js';
import { pitchStrict, toneOfEvents, growlReport } from '../lab/growl.mjs';

const SR = 48000, WIN = 2048;
// 決定的な乱数（毎回同じ合成音にする）
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };

/** ローパスしたノイズ（うなり の自己相関を真似る: lag 0 から単調に下がる） */
function pinkish(seed = 1, alpha = 0.97) {
  const r = rng(seed), x = new Float32Array(WIN);
  let y = 0;
  for (let i = 0; i < WIN; i++) { y = alpha * y + (1 - alpha) * r(); x[i] = y * 20; }
  return x;
}
/** 周期パルス列（f1 → f2 Hz に少しずつ動く。本物の声の揺れの真似）＋ 小さいノイズ。
 *  完全に周期的（f1 = f2）だと本体の pitch() も直し案も 1 オクターブ下に出る（重なりの正規化 N/(N−L) で 2 周期のラグがわずかに勝つ。accuracy.md 11-27 の弱点）ので、少し動かす */
function pulses(f1, f2 = f1, seed = 2, noise = 0.02) {
  const r = rng(seed), x = new Float32Array(WIN);
  let ph = 0;
  for (let i = 0; i < WIN; i++) {
    ph += (f1 + (f2 - f1) * i / WIN) / SR;
    const p = ph % 1;
    x[i] = (p < 0.08 ? Math.exp(-p * 40) : 0) + noise * r();
  }
  return x;
}
function white(seed = 3) { const r = rng(seed), x = new Float32Array(WIN); for (let i = 0; i < WIN; i++) x[i] = r(); return x; }
function wav(path) {
  const b = readFileSync(new URL(path, import.meta.url));
  const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22);
  let off = 12; while (b.toString('ascii', off, off + 4) !== 'data') off += 8 + b.readUInt32LE(off + 4);
  const len = b.readUInt32LE(off + 4) / 2 / ch, x = new Float32Array(len);
  for (let i = 0; i < len; i++) x[i] = b.readInt16LE(off + 8 + i * 2 * ch) / 32768;
  return { x, sr };
}

test('pitchStrict: ローパスしたノイズは 0（取れない）。本体 pitch() も 2026-12-05 に同じ直しが入ったので 0（12-04 までは ≈1400 Hz に貼り付いていた）', () => {
  const x = pinkish();
  const s = pitchStrict(x, SR);
  assert.equal(s.f0, 0);
  assert.ok(s.acPeak < 0.5, 'acPeak は低い（ざらつき）: ' + s.acPeak);
  assert.equal(pitch(x, SR), 0, '本体の pitch() も取れない（貼り付かない）');
  // 本体と lab は同じ中身: 合成音 3 種で f0 が一致
  for (const seg of [pinkish(5, 0.9), pulses(140, 150, 7), pulses(600, 620, 8), white(9)]) {
    assert.equal(pitch(seg, SR), pitchStrict(seg, SR).f0, '本体 pitch() と pitchStrict() の f0 が同じ');
  }
});

test('pitchStrict: 250 Hz 前後のパルス列は本体と同じ値（±5 Hz）で、acPeak が高い。白色ノイズは 0 で acPeak < 0.3', () => {
  const x = pulses(245, 255);
  const p = pitch(x, SR), s = pitchStrict(x, SR);
  assert.ok(Math.abs(p - 250) < 5, '本体: ' + p);
  assert.ok(Math.abs(s.f0 - 250) < 5, '直し案: ' + s.f0);
  assert.ok(Math.abs(s.f0 - p) < 0.5, '本体と同じ値: ' + s.f0 + ' vs ' + p);
  assert.ok(s.acPeak > 0.6, 'acPeak: ' + s.acPeak);
  // 完全に周期的だと両方とも 1 オクターブ下（既知の弱点。直し案はこれを直すものではない）
  const flat = pulses(250, 250);
  assert.ok(Math.abs(pitch(flat, SR) - 125) < 2 && Math.abs(pitchStrict(flat, SR).f0 - 125) < 2, '完全に周期的: ' + pitch(flat, SR));
  assert.ok(s.zero > 0 && s.zero < SR / 250, '最初に 0 を切る lag は 1 周期より前: ' + s.zero);
  const w = pitchStrict(white(), SR);
  assert.equal(w.f0, 0);
  assert.ok(w.acPeak < 0.3, 'acPeak: ' + w.acPeak);
  assert.deepEqual(pitchStrict(new Float32Array(WIN), SR), { f0: 0, acPeak: 0, zero: -1 });
});

test('toneOfEvents: 本体と同じ窓を選ぶ（声ごとの f0 が analyzeSamples の events と一致）、合成の吠え・長声は直し案でも同じ f0・貼り付き 0', () => {
  for (const f of ['../fixtures/bark4.wav', '../fixtures/howl.wav']) {
    const { x, sr } = wav(f);
    const a = analyzeSamples(x, sr);
    const t = toneOfEvents(x, sr, a);
    assert.equal(t.events.length, a.events.length, f);
    for (let i = 0; i < t.events.length; i++) {
      assert.equal(t.events[i].f0, Math.round(a.events[i].f0), `${f} 声 ${i} の f0 が本体と同じ`);
      assert.ok(Math.abs(t.events[i].f0Strict - t.events[i].f0) <= Math.max(5, t.events[i].f0 * 0.03), `${f} 声 ${i}: 直し案 ${t.events[i].f0Strict} vs 本体 ${t.events[i].f0}`);
      assert.ok(t.events[i].acPeak > 0.3, `${f} 声 ${i} の acPeak: ${t.events[i].acPeak}`);
    }
    assert.equal(t.stuck, 0); assert.equal(t.stuckStrict, 0); assert.equal(t.zeroStrict, 0);
    assert.ok(Math.abs(t.f0 - Math.round(a.feats.f0)) <= 1, `${f} 塊の f0: ${t.f0} vs ${a.feats.f0}`);
  }
});

test('growlReport: 種類ごとに 貼り付き・取れない・acPeak の行が出る。tone の無い行は数えない。空なら空', () => {
  const ev = (f0, f0Strict, acPeak, cent = 1500) => ({ start: 0, f0, f0Strict, acPeak, cent, picks: 3 });
  const row = (file, category, source, events) => ({ file, category, source, n: events.length, tone: { events } });
  const base = [
    row('1-1.wav', 'dog', 'ESC-50', [ev(600, 598, 0.8), ev(650, 650, 0.9)]),
    row('2-2.wav', 'dog', 'ESC-50', [ev(500, 500, 0.7)]),
    row('growl.wav', 'dog(cc0)', 'CC0', [ev(1392, 0, 0.2, 900)]),
    { file: 'old.wav', category: 'dog', source: 'ESC-50', n: 1 },
  ];
  const pp = [
    row('g1.wav', 'dog(pp:growl)', 'PlayPant', [ev(1392, 0, 0.25, 800), ev(1411, 0, 0.3, 850), ev(179, 180, 0.6, 1000)]),
    row('b1.wav', 'dog(pp:bark)', 'PlayPant', [ev(660, 660, 0.85, 1800)]),
  ];
  const { md, result } = growlReport(pp, base);
  assert.match(md, /\| （基準）ESC-50 の吠え \| 2 \| 3 \| 0\/3（0%） \| 0\/3（0%） \| 598 \| 600 \| 0\.80（0\.70–0\.90） \| 0\/3（0%） \| 1500 \|/);
  assert.match(md, /\| dog\(pp:growl\) \| 1 \| 3 \| 2\/3（67%） \| 2\/3（67%） \| 180 \| 179 \| 0\.30（0\.25–0\.60） \| 2\/3（67%） \| 850 \|/);
  assert.match(md, /\| dog\(pp:bark\) \| 1 \| 1 \| 0\/1（0%） \| 0\/1（0%） \| 660 \| 660 \|/);
  assert.match(md, /\| （参考）CC0 growl\.wav \| 1 \| 1 \| 1\/1（100%） \| 1\/1（100%） \| — \| — \| 0\.20（0\.20–0\.20） \| 1\/1（100%） \| 900 \|/);
  assert.equal(result['（基準）ESC-50 の吠え'].clips, 2, 'tone の無い行は数えない');
  assert.equal(result['dog(pp:growl)'].stuck, 2);
  assert.deepEqual(growlReport([], []), { md: '', result: {} });
  assert.deepEqual(growlReport([], [{ file: 'old.wav', category: 'dog', source: 'ESC-50', n: 1 }]), { md: '', result: {} });
});
