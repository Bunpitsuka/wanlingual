// しきい値の「2 段目」の副作用を数える tests/lab/thrcap.mjs の単体テスト（plan #13b 設計メモ 9、2026-12-11）。fixtures と合成音だけ、ネット不要。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeSamples } from '../../app/js/features.js';
import { readWav } from '../lab/wav.mjs';
import { thresholds, countEvents, secondStage, thrCapReport } from '../lab/thrcap.mjs';

const SR = 48000;
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };

/** 連吠え: 間に静かな区間がある（本体の 20% 点 × 4 はピークよりずっと下 → 頭打ちは効かない） */
function barks({ n = 4, onSec = 0.15, gapSec = 0.3, amp = 0.5, seed = 1 } = {}) {
  const r = rng(seed), total = Math.round((0.2 + n * (onSec + gapSec)) * SR), x = new Float32Array(total);
  for (let k = 0; k < n; k++) {
    const s = Math.round((0.1 + k * (onSec + gapSec)) * SR), e = s + Math.round(onSec * SR);
    for (let i = s; i < e; i++) x[i] = amp * Math.sin(2 * Math.PI * 500 * i / SR) * (0.7 + 0.3 * r());
  }
  for (let i = 0; i < total; i++) x[i] += 0.0005 * r();
  return x;
}
/** 鳴きっぱなし・遠吠え: 塊いっぱいに声が続き、静かな区間が無い（20% 点 × 4 がピークを超える → 本体は 0 回） */
function howl({ sec = 1.6, amp = 0.3, seed = 2 } = {}) {
  const r = rng(seed), total = Math.round(sec * SR), x = new Float32Array(total);
  for (let i = 0; i < total; i++) x[i] = amp * (0.8 + 0.2 * Math.sin(2 * Math.PI * 0.7 * i / SR)) * Math.sin(2 * Math.PI * 400 * i / SR) + 0.002 * r();
  return x;
}

test('thresholds/countEvents: 本体 analyzeSamples() と同じ しきい値・ピーク・回数になる（fixtures 3 本・合成 2 本）', () => {
  const cases = ['bark4', 'howl', 'mic10s'].map(f => readWav(new URL(`../fixtures/${f}.wav`, import.meta.url).pathname));
  cases.push({ x: barks(), sr: SR }, { x: howl(), sr: SR });
  for (const { x, sr } of cases) {
    const a = analyzeSamples(x, sr);
    const t = thresholds(x, { cap: null });
    assert.ok(Math.abs(t.thr - a.thr) < 1e-9, 'thr');
    assert.ok(Math.abs(t.peak - a.peak) < 1e-9, 'peak');
    assert.equal(t.thr2, t.thr, 'cap 無しなら 2 段目も同じ');
    assert.equal(countEvents(t.rms, t.thr, sr).n, a.feats.n, '回数');
    assert.equal(secondStage(x, sr).n, a.feats.n, 'secondStage().n は本体の回数');
  }
});

test('secondStage: 静かな区間がある連吠えでは頭打ちが効かず n2 = n、声が続く塊では本体 0 回 → 2 段目で 1 回以上', () => {
  const b = secondStage(barks(), SR);
  assert.equal(b.n, 4);
  assert.equal(b.n2, 4);
  assert.equal(b.capped, false);
  assert.ok(b.headroomDb < -6, `連吠えの headroom はピークの 6 dB より下（${b.headroomDb}）`);
  const h = secondStage(howl(), SR);
  assert.equal(h.n, 0, '本体は しきい値 ≥ ピーク で 0 回');
  assert.ok(h.headroomDb >= 0, `headroom は 0 dB 以上（${h.headroomDb}）`);
  assert.equal(h.capped, true);
  assert.ok(h.n2 >= 1, `2 段目で拾える（${h.n2}）`);
  assert.ok(h.thr2Db < h.peakDb, '2 段目の しきい値 はピークの下');
  // 本体の analyzeSamples() は既定（secondStage 無し）では 0 回のまま。2026-12-12 に本体へ入れた opts.secondStage では lab の n2 と同じ回数
  assert.equal(analyzeSamples(howl(), SR).feats.n, 0);
  assert.equal(analyzeSamples(howl(), SR, { secondStage: true }).feats.n, h.n2);
});

test('thrCapReport: 種類ごとの行と「2 段目で拾える」の数が出る、材料が無ければ空', () => {
  const cl = (n, n2, hr) => ({ n, cap: { n, n2, headroomDb: hr, capped: hr > -6, thrDb: -20, thr2Db: -26, peakDb: -10 } });
  const rows = [
    { source: 'ESC-50', category: 'dog', file: 'a.wav', clusterDrops: [cl(3, 3, -24), cl(0, 1, 2)], cap: { n: 3, n2: 3, headroomDb: -20 } },
    { source: 'ESC-50', category: 'rain', file: 'r.wav', clusterDrops: [cl(0, 2, 1), cl(0, 0, -3), cl(1, 1, -8)], cap: { n: 1, n2: 1, headroomDb: -3 } },
  ];
  const pp = [{ source: 'PlayPant', category: 'human(pp)', cap: { n: 0, n2: 1, headroomDb: 0.5, capped: true } }, { source: 'PlayPant', category: 'dog(pp:growl)', cap: { n: 2, n2: 2, headroomDb: -12, capped: false } }];
  const fsd = [{ source: 'FSD50K-CC0', id: '220104', fsdKind: 'Dog だけ', clusterDrops: [cl(0, 1, 3)], cap: { n: 0, n2: 1, headroomDb: 4, peakDb: -12 } }];
  const md = thrCapReport(rows, pp, fsd);
  assert.match(md, /2 段目/);
  assert.match(md, /\| ESC-50 吠え（塊） \| 2 \| 1 \| \*\*1\*\* \| 0\/1 \|/);
  assert.match(md, /\| ESC-50 犬以外 8 クラス（塊） \| 3 \| 2 \| \*\*1\*\* \| 0\/1 \|/);
  assert.match(md, /\| 　犬以外: rain \| 3 \|/);
  assert.match(md, /\| Dog play pant human\(pp\)（切り出し） \| 1 \| 1 \| \*\*1\*\* \|/);
  assert.match(md, /\| Dog play pant dog\(pp:growl\)（切り出し） \| 1 \| 0 \| \*\*0\*\* \| 0\/1 \|/);
  assert.match(md, /\| FSD50K CC0 Dog だけ（塊） \| 1 \| 1 \| \*\*1\*\* \|/);
  assert.match(md, /\| FSD50K CC0 全部（ファイル全体） \| 1 \| 1 \| \*\*1\*\* \|/);
  assert.match(md, /220104 Dog だけ: ファイル全体 0 → 1 回（headroom 4\.0 dB、ピーク -12\.0 dBFS）、塊 0→1/);
  assert.equal(thrCapReport([{ source: 'ESC-50', category: 'dog', clusterDrops: [] }]), '');
});
