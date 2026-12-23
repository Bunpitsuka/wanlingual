// tests/lab/resample.mjs（検証用の窓付き sinc リサンプラ）の単体テスト。本体には入れていない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resample } from '../lab/resample.mjs';

const sine = (f, sr, n) => { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = Math.sin(2 * Math.PI * f * i / sr); return x; };
const maxErr = (y, f, sr, skip = 500) => { let e = 0; for (let i = skip; i < y.length - skip; i++) e = Math.max(e, Math.abs(y[i] - Math.sin(2 * Math.PI * f * i / sr))); return e; };

test('resample: 1 kHz の正弦波は 44.1 → 48 kHz（上げる）でも 44.1 → 16 kHz（下げる）でも振幅・位相が保たれる（端を除いて誤差 1e-4 未満）、長さは floor(N × to / from)', () => {
  const x = sine(1000, 44100, 44100);
  const up = resample(x, 44100, 48000);
  assert.equal(up.length, 48000);
  assert.ok(maxErr(up, 1000, 48000) < 1e-4, '48 kHz: ' + maxErr(up, 1000, 48000));
  const down = resample(x, 44100, 16000);
  assert.equal(down.length, 16000);
  assert.ok(maxErr(down, 1000, 16000) < 1e-4, '16 kHz: ' + maxErr(down, 1000, 16000));
  // 同じ sr ならコピー
  const same = resample(x, 44100, 44100);
  assert.notEqual(same, x); assert.deepEqual(Array.from(same.subarray(0, 8)), Array.from(x.subarray(0, 8)));
});

test('resample: 16 kHz に落とすとき 20 kHz の成分は消える（エイリアスしない）', () => {
  const z = resample(sine(20000, 44100, 44100), 44100, 16000);
  let mx = 0; for (let i = 500; i < z.length - 500; i++) mx = Math.max(mx, Math.abs(z[i]));
  assert.ok(mx < 1e-3, '20 kHz の残り: ' + mx);
});

test('resample: sr が 0 以下なら例外', () => {
  assert.throws(() => resample(new Float32Array(10), 0, 48000), /sr must be > 0/);
});
