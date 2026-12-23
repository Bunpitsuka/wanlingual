// 特徴量抽出と判定の単体テスト（node --test）。合成した吠え声WAVを使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as features from '../../app/js/features.js';
import { analyzeSamples } from '../../app/js/features.js';
import { rules, predict, knn, neighbors, growth, tally, explain, terms, WEIGHTS, CATS, continuedNote, noBarkHint, NO_BARK_QUIET, NO_BARK_CONTINUOUS } from '../../app/js/classify.js';

function wav(path) {
  const b = readFileSync(new URL(path, import.meta.url));
  const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22);
  let off = 12; while (b.toString('ascii', off, off + 4) !== 'data') off += 8 + b.readUInt32LE(off + 4);
  const len = b.readUInt32LE(off + 4) / 2 / ch, x = new Float32Array(len);
  for (let i = 0; i < len; i++) x[i] = b.readInt16LE(off + 8 + i * 2 * ch) / 32768;
  return { x, sr };
}

test('4連吠え: 回数・間隔・ピッチが合成値に近い', () => {
  const { x, sr } = wav('../fixtures/bark4.wav');
  const a = analyzeSamples(x, sr);
  assert.equal(a.feats.n, 4);
  assert.ok(Math.abs(a.feats.gap - 0.30) < 0.06, 'gap≈300ms: ' + a.feats.gap);
  assert.ok(a.feats.f0 > 520 && a.feats.f0 < 760, 'f0≈620Hz: ' + a.feats.f0);
  assert.ok(a.feats.dur > 0.07 && a.feats.dur < 0.2, 'dur: ' + a.feats.dur);
});

test('pitch(): ローパスしたノイズ（うなり の自己相関の真似）は 0、低いパルス列は ≈145 Hz、吠え・長声の fixtures の f0 は直す前（2026-12-04）と同じ', () => {
  const { pitch } = features;
  const SR = 48000, WIN = 2048;
  const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
  // lag 0 から単調に下がるだけの音: 直す前は探索の下端（≈1400 Hz）に貼り付いていた（docs/accuracy.md 2026-11-27）
  const r = rng(1), noise = new Float32Array(WIN);
  for (let i = 0, y = 0; i < WIN; i++) { y = 0.97 * y + 0.03 * r(); noise[i] = y * 20; }
  assert.equal(pitch(noise, SR), 0);
  // 140 → 150 Hz に揺れるパルス列（うなり の帯。完全に周期的だと 1 オクターブ下に出る既知の弱点があるので少し動かす）
  const r2 = rng(2), low = new Float32Array(WIN);
  for (let i = 0, ph = 0; i < WIN; i++) { ph += (140 + 10 * i / WIN) / SR; const p = ph % 1; low[i] = (p < 0.08 ? Math.exp(-p * 40) : 0) + 0.02 * r2(); }
  const lp = pitch(low, SR);
  assert.ok(lp > 135 && lp < 155, '低いパルス列: ' + lp);
  // fixtures: 直す前の値（events[].f0）と 0.1 Hz 以内で同じ
  const before = { bark4: [661.6, 653.4, 653.7, 653.8], howl: [419.3], mic10s: [685.2, 694.2, 687.0, 533.3, 527.9] };
  for (const [name, f0s] of Object.entries(before)) {
    const { x, sr } = wav(`../fixtures/${name}.wav`);
    const a = analyzeSamples(x, sr, name === 'mic10s' ? { thrAbs: 0.01 } : {});
    assert.deepEqual(a.events.map(e => +e.f0.toFixed(1)), f0s, name);
  }
});

test('サンプリング周波数: 44.1 kHz の fixtures を 48 kHz（スマホの AudioContext の既定）に上げても、回数・長さ・間隔・f0・lvlDrop・ルールの 6 つの数字と 1 位が同じ帯（2026-12-24）', async () => {
  // fixtures・ESC-50 は 44.1 kHz だが、Android・近年の iPhone の AudioContext は 48 kHz。features.js の窓は「サンプル数」固定（frame 1024 / hop 256 / pitch 2048）なので
  // sr で時間の幅が 8% 変わる。本物の吠え（ESC-50 40 本）では f0 中央値 1.9%・cent 0.4%・回数 71/72 塊が同じ、1 位が変わる塊は 70 中 6（うち 4 は接戦）＝ docs/accuracy.md 2026-12-24。
  // ここは合成音 3 本で「同じ帯」を固定する（数字が動く直しを入れたら、ここも一緒に見直す）。
  const { resample } = await import('../lab/resample.mjs');
  const TO = 48000;
  for (const name of ['bark4', 'howl', 'mic10s']) {
    const { x, sr } = wav(`../fixtures/${name}.wav`);
    assert.equal(sr, 44100, name);
    const opts = name === 'mic10s' ? { thrAbs: 0.01 } : {};
    const a = analyzeSamples(x, sr, opts), b = analyzeSamples(resample(x, sr, TO), TO, opts);
    const fa = a.feats, fb = b.feats;
    assert.equal(fb.n, fa.n, name + ': 回数');
    assert.ok(Math.abs(fb.dur / fa.dur - 1) < 0.05, `${name}: dur ${fa.dur} → ${fb.dur}`);
    if (fa.n >= 2) assert.ok(Math.abs(fb.gap / fa.gap - 1) < 0.03, `${name}: gap ${fa.gap} → ${fb.gap}`);
    assert.ok(Math.abs(fb.f0 / fa.f0 - 1) < 0.02, `${name}: f0 ${fa.f0} → ${fb.f0}`);
    assert.ok(Math.abs(fb.cent / fa.cent - 1) < 0.05, `${name}: cent ${fa.cent} → ${fb.cent}`);
    assert.ok(Math.abs(fb.lvlDrop - fa.lvlDrop) < 0.2, `${name}: lvlDrop ${fa.lvlDrop} → ${fb.lvlDrop}`);
    assert.ok(Math.abs(b.peak / a.peak - 1) < 0.03, `${name}: peak ${a.peak} → ${b.peak}`);
    const ra = rules(fa), rb = rules(fb);
    const top = r => Object.entries(r).sort((p, q) => q[1] - p[1])[0][0];
    assert.equal(top(rb), top(ra), name + ': ルール 1 位');
    for (const { k } of CATS) assert.ok(Math.abs(rb[k] - ra[k]) < 0.015, `${name}: ${k} ${ra[k]} → ${rb[k]}`);
  }
});

test('長い1声: 1回・長い', () => {
  const { x, sr } = wav('../fixtures/howl.wav');
  const a = analyzeSamples(x, sr);
  assert.equal(a.feats.n, 1);
  assert.ok(a.feats.dur > 0.5, 'dur: ' + a.feats.dur);
});

test('無音: 吠え0回', () => {
  const { x, sr } = wav('../fixtures/silence.wav');
  assert.equal(analyzeSamples(x, sr).feats.n, 0);
});

test('ルール: 規則的な連吠えは「要求/警戒/うれしい」寄り、長い1声は「さみしい/威嚇」寄り', () => {
  const a = analyzeSamples(wav('../fixtures/bark4.wav').x, 44100).feats;
  const h = analyzeSamples(wav('../fixtures/howl.wav').x, 44100).feats;
  const topK = s => Object.entries(s).sort((p, q) => q[1] - p[1])[0][0];
  assert.ok(['demand', 'alarm', 'excited'].includes(topK(rules(a))), 'bark4 → ' + topK(rules(a)));
  assert.ok(['lonely', 'threat'].includes(topK(rules(h))), 'howl → ' + topK(rules(h)));
  const sum = Object.values(rules(a)).reduce((p, q) => p + q, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
});

test('個体学習: 飼い主ラベルが増えると kNN の重みが効く', () => {
  const f = analyzeSamples(wav('../fixtures/bark4.wav').x, 44100).feats;
  assert.equal(knn(f, []), null);
  const samples = Array.from({ length: 12 }, () => ({ label: 'demand', f: { ...f, n: f.n + (Math.random() - .5) } }));
  const s = predict(f, samples);
  const topK = Object.entries(s).sort((p, q) => q[1] - p[1])[0][0];
  assert.equal(topK, 'demand');
});

test('育成度: 段階と的中率', () => {
  const s0 = growth([]); assert.equal(s0.stage, 'たまご'); assert.equal(s0.accuracy, null);
  const five = Array.from({ length: 5 }, (_, i) => ({ label: 'play', pred: i % 2 ? 'play' : 'alarm', f: {} }));
  const g = growth(five); assert.equal(g.stage, '子犬'); assert.equal(g.toNext, 10); assert.equal(g.accuracy, 2 / 5);
  assert.equal(CATS.length, 6);
});

test('気持ち別の集計: 正解ラベルごとの件数と当たり数、多い順。0 件は出さない', () => {
  const t = tally([
    { label: 'play', pred: 'play' }, { label: 'play', pred: 'alarm' }, { label: 'play', pred: null },
    { label: 'alarm', pred: 'alarm' }, { label: 'bogus', pred: 'alarm' },
  ]);
  assert.deepEqual(t.map(c => [c.label, c.n, c.hits]), [['遊ぼう', 3, 1], ['警戒', 1, 1]]);
  assert.deepEqual(tally([]), []);
  assert.deepEqual(tally(undefined), []);
});

test('ルールの重みは項ごとの合計と一致し、全部の気持ちぶん定義されている（explain と同じ材料を見る）', () => {
  const f = { n: 4, dur: 0.12, gap: 0.3, f0: 620, cent: 2400, gapCv: 0.05, durCv: 0.1 };
  const t = terms(f), r = rules(f);
  assert.deepEqual(Object.keys(WEIGHTS).sort(), CATS.map(c => c.k).sort());
  const raw = {}; for (const k in WEIGHTS) raw[k] = WEIGHTS[k].reduce((a, [n, w]) => a + w * t[n], 0);
  const sum = Object.values(raw).reduce((a, b) => a + b, 0);
  for (const k in raw) assert.ok(Math.abs(raw[k] / sum - r[k]) < 1e-12, k);
  // 1 回しか吠えていなければ間隔の項は「速い 0／ゆっくり 0.5」、ピッチが取れなければ高い／低いは 0.5
  const one = terms({ ...f, n: 1 }); assert.equal(one.fast, 0); assert.equal(one.slow, 0.5);
  const np = terms({ ...f, f0: 0 }); assert.equal(np.highP, 0.5); assert.equal(np.lowP, 0.5);
});

test('判定の「なぜ」: 効いた特徴を最大 3 つ、数字つきの短い日本語で。取れていない特徴は挙げない', () => {
  const bark = analyzeSamples(wav('../fixtures/bark4.wav').x, 44100).feats;
  const howl = analyzeSamples(wav('../fixtures/howl.wav').x, 44100).feats;
  const topK = s => Object.entries(s).sort((p, q) => q[1] - p[1])[0][0];
  const rb = explain(bark, topK(rules(bark)), []);
  assert.ok(rb.length >= 1 && rb.length <= 3, JSON.stringify(rb));
  assert.ok(rb.some(r => /間隔|短い声|回数/.test(r)), '連吠えの根拠: ' + rb.join('・'));
  assert.ok(rb.every(r => r.length <= 24), '短く: ' + rb.join('・'));
  const rh = explain(howl, topK(rules(howl)), []);
  assert.ok(rh.some(r => r.includes('長い声')), '長声の根拠: ' + rh.join('・'));
  assert.ok(!rh.some(r => /間隔|回数/.test(r)), '1 回だけなら間隔・回数は挙げない: ' + rh.join('・'));
  // ピッチが取れていなければ Hz を挙げない。知らない気持ち・特徴量なしは空
  const noPitch = explain({ ...bark, f0: 0 }, 'excited', []);
  assert.ok(!noPitch.some(r => r.includes('Hz')), noPitch.join('・'));
  assert.deepEqual(explain(bark, 'bogus', []), []);
  assert.deepEqual(explain(null, 'alarm', []), []);
  // どちらとも言えない特徴（当てはまり 0.6 未満）は挙げない → 中くらいの声は決め手なしになりうる
  const mid = explain({ n: 1, dur: 0.35, gap: 0, f0: 500, cent: 1900, gapCv: 0, durCv: 0 }, 'threat', []);
  assert.ok(mid.every(r => !r.includes('高すぎない')), mid.join('・'));
});

test('判定の「なぜ」: 教えた声が 3 件以上あれば、似た声のうち何件がその気持ちだったかを 1 つ足す', () => {
  const f = analyzeSamples(wav('../fixtures/bark4.wav').x, 44100).feats;
  assert.equal(neighbors(f, [{ label: 'demand', f }, { label: 'demand', f }]), null);
  const samples = [
    ...Array.from({ length: 4 }, () => ({ label: 'demand', f: { ...f, n: f.n + 1 } })),
    { label: 'play', f: { ...f, f0: f.f0 + 5 } },
    { label: 'alarm', f: { ...f, n: 12, gap: 2, f0: 1200, cent: 5000 } }, // 遠い
  ];
  const nn = neighbors(f, samples);
  assert.equal(nn.length, 5);
  assert.ok(!nn.some(e => e.l === 'alarm'), '遠いサンプルは 5 件に入らない');
  const r = explain(f, 'demand', samples);
  assert.equal(r.at(-1), '教えてもらった似た声 5件のうち 4件が「要求」');
  assert.ok(r.length <= 4);
  // 似た声にその気持ちが 1 件も無ければ kNN の行は足さない
  assert.ok(!explain(f, 'lonely', samples).some(r => r.includes('似た声')));
});

/** 合成の連吠え: 620Hz の 120ms の声を 300ms 間隔で、声ごとの大きさ amps（0〜1）で並べる */
function synthBarks(amps, sr = 44100) {
  const dur = 0.12, gap = 0.30, x = new Float32Array(Math.round(sr * (0.3 + amps.length * (dur + gap))));
  amps.forEach((a, k) => {
    const o = Math.round(sr * (0.15 + k * (dur + gap))), n = Math.round(sr * dur);
    for (let i = 0; i < n; i++) x[o + i] = a * Math.sin(2 * Math.PI * 620 * i / sr) * Math.sin(Math.PI * i / n);
  });
  return x;
}

test('lvlDrop（#13b (i)）: 同じ大きさの 4 連吠えは ≒ 0 dB、4 回のうち 2 回を 1/4 の大きさ（-12 dB）にすると中央値が上がる。1 回だけなら 0', () => {
  const even = analyzeSamples(synthBarks([0.5, 0.5, 0.5, 0.5]), 44100);
  assert.equal(even.feats.n, 4);
  assert.ok(even.feats.lvlDrop >= 0 && even.feats.lvlDrop < 1, 'そろった連吠え: ' + even.feats.lvlDrop);
  // 4 回のうち 2 回を 1/4 の大きさに → 中央値は 0 と 12 の間（median(0,0,12,12) = 6）
  const mixed = analyzeSamples(synthBarks([0.5, 0.125, 0.5, 0.125]), 44100);
  assert.equal(mixed.feats.n, 4);
  assert.ok(mixed.feats.lvlDrop > 3 && mixed.feats.lvlDrop < 9, '小さい声が混ざる: ' + mixed.feats.lvlDrop);
  // bark4.wav（合成の 4 連、同じ大きさ）も 0 寄り。howl.wav（1 回）は 0。無音は 0
  assert.ok(analyzeSamples(wav('../fixtures/bark4.wav').x, 44100).feats.lvlDrop < 1);
  assert.equal(analyzeSamples(wav('../fixtures/howl.wav').x, 44100).feats.lvlDrop, 0);
  assert.equal(analyzeSamples(wav('../fixtures/silence.wav').x, 44100).feats.lvlDrop, 0);
});

test('levelDrop（純粋関数）: 最大の声からの dB 差の中央値。2 回未満・0 は 0。判定の数字（rules）は lvlDrop があっても無くても同じ', async () => {
  const { levelDrop } = await import('../../app/js/features.js');
  assert.equal(levelDrop([0.1, 0.1, 0.1]), 0);
  assert.ok(Math.abs(levelDrop([0.1, 0.05]) - 3) < 0.05, '0.1 と 0.05 → 0 と 6.02 の中央値 3.01');
  assert.ok(Math.abs(levelDrop([0.2, 0.02, 0.02]) - 20) < 0.01, '20 dB 下が 2 回 → 中央値 20');
  assert.equal(levelDrop([0.3]), 0); assert.equal(levelDrop([]), 0); assert.equal(levelDrop([0, 0.1]), 0, '0 は数えない → 1 回扱い');
  const f = analyzeSamples(wav('../fixtures/bark4.wav').x, 44100).feats;
  const { lvlDrop, ...without } = f;
  assert.ok(typeof lvlDrop === 'number');
  assert.deepEqual(rules(f), rules(without), 'ルールは lvlDrop を見ない（(i) では判定を変えない）');
  assert.deepEqual(predict(f, []), predict(without, []));
});

test('#13b (ii): vec() は 8 次元。lvlDrop の無い古いサンプルは 0 として読み（undefined と 0 で同じ距離）、古いサンプル同士の近い順・距離は 7 次元のときと変わらない', async () => {
  const { vec } = await import('../../app/js/classify.js');
  // 固定の特徴量（乱数は使わない）。old は 2026-11-15 より前に保存された 7 つの数字だけのサンプル
  const base = { n: 4, dur: 0.15, gap: 0.5, f0: 650, cent: 1500, gapCv: 0.6, durCv: 0.2 };
  const old = (label, dn) => ({ label, f: { ...base, n: base.n + dn } });
  const fresh = (label, dn, lvlDrop) => ({ label, f: { ...base, n: base.n + dn, lvlDrop } });
  const olds = [old('demand', 0), old('demand', 1), old('play', 3), old('alarm', 5), old('lonely', 8)];
  const qOld = { ...base, n: 4.4 }; // 判定する塊を古い形で
  // 8 次元で、8 本目は 0〜1（12 dB で 1）。無ければ 0
  assert.equal(vec(qOld).length, 8);
  assert.equal(vec(qOld)[7], 0);
  assert.equal(vec({ ...base, lvlDrop: 6 })[7], 0.5);
  assert.equal(vec({ ...base, lvlDrop: 20 })[7], 1, '12 dB で頭打ち');
  assert.deepEqual(vec(qOld).slice(0, 7), vec({ ...base, n: 4.4, lvlDrop: 6 }).slice(0, 7), '既存の 7 本は触らない');
  // 古いサンプル同士: 8 本目が全部 0 なので、距離は 7 次元のときと同じ（ここでは n だけ違うので |Δn|/12）
  const nn = neighbors(qOld, olds);
  assert.deepEqual(nn.map(e => e.l), ['demand', 'demand', 'play', 'alarm', 'lonely']);
  for (const [i, dn] of [0.4, 0.6, 2.6, 4.6, 7.6].entries()) assert.ok(Math.abs(nn[i].d - dn / 12) < 1e-12, `距離 ${i}: ${nn[i].d}`);
  // 約束（設計メモ 3）: lvlDrop が undefined でも 0 でも同じ距離・同じ判定
  const mixed = [olds[0], fresh('demand', 1, 0.3), olds[2], fresh('alarm', 5, 6.0), fresh('lonely', 8, 1.2)];
  const q = { ...base, n: 4.4, lvlDrop: 5.0 };
  const zero = mixed.map(s => ({ ...s, f: { ...s.f, lvlDrop: s.f.lvlDrop ?? 0 } }));
  assert.deepEqual(neighbors(q, zero), neighbors(q, mixed));
  assert.deepEqual(knn(q, zero), knn(q, mixed));
  assert.deepEqual(predict(q, zero), predict(q, mixed));
  // 判定する塊の lvlDrop が無い（古い形）なら 0 で読むので、lvlDrop: 0 を付けたものと同じ
  assert.deepEqual(neighbors(qOld, mixed), neighbors({ ...qOld, lvlDrop: 0 }, mixed));
  // store.js の importJSON と同じ検査（typeof f.n === 'number'）は、キーが増えても通る
  for (const s of mixed) assert.equal(typeof s.f.n, 'number');
});

test('#13b (ii): lvlDrop が kNN の距離に効く。7 つの数字が同じなら「小さい声が混ざる」サンプルの方が くんくん相当の塊に近い。ルール（rules）は lvlDrop を見ない', () => {
  const base = { n: 4, dur: 0.15, gap: 0.5, f0: 650, cent: 1500, gapCv: 0.6, durCv: 0.2 };
  const q = { ...base, lvlDrop: 5.0 }; // くんくん相当（CC0 の塊 5.0〜5.5 dB）
  const samples = [
    { label: 'demand', f: { ...base } },               // 古い形（0 扱い）
    { label: 'alarm',  f: { ...base, lvlDrop: 0.4 } }, // そろった吠え
    { label: 'lonely', f: { ...base, lvlDrop: 5.5 } }, // 小さい声が混ざる
  ];
  const nn = neighbors(q, samples);
  assert.equal(nn[0].l, 'lonely');
  assert.ok(Math.abs(nn[0].d - 0.5 / 12) < 1e-12, 'lonely との距離 = |5.5 − 5.0| / 12');
  assert.ok(Math.abs(nn[2].d - 5.0 / 12) < 1e-12, '古い形（0）との距離 = 5.0 / 12');
  assert.equal(nn[1].l, 'alarm');
  // 距離重み kNN は lonely が最大。ルールは lvlDrop の有無で同じ（(iii) はまだ）
  const k = knn(q, samples);
  assert.ok(k.lonely > k.alarm && k.alarm > k.demand, JSON.stringify(k));
  const { lvlDrop, ...without } = q;
  assert.deepEqual(rules(q), rules(without));
  // explain() の kNN の 1 行は 8 次元でも出る（E2E の「教えてもらった似た声」の確認と同じ）
  const why = explain(q, 'lonely', samples);
  assert.ok(why.some(s => s.includes('教えてもらった似た声 3件のうち 1件が「さみしい」')), why.join(' / '));
});

// ---------- しきい値の「2 段目」（plan #13b 設計メモ 9、2026-12-12） ----------
const SR2 = 48000;
const rng2 = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
/** 鳴きっぱなし・遠吠え: 塊いっぱいに声が続き静かな区間が無い（tests/unit/lab-thrcap.test.mjs の howl() と同じ合成） */
function longVoice({ sec = 1.6, amp = 0.3, seed = 2 } = {}) {
  const r = rng2(seed), total = Math.round(sec * SR2), x = new Float32Array(total);
  for (let i = 0; i < total; i++) x[i] = amp * (0.8 + 0.2 * Math.sin(2 * Math.PI * 0.7 * i / SR2)) * Math.sin(2 * Math.PI * 400 * i / SR2) + 0.002 * r();
  return x;
}

test('secondStage: 既定は従来どおり（fixtures 3 本は しきい値・回数・f0 が不変）、オンでも 20% 点 × 4 がピークの半分より下なら何も変わらない', async () => {
  const { secondStage } = await import('../lab/thrcap.mjs');
  for (const name of ['bark4', 'howl', 'mic10s', 'silence']) {
    const { x, sr } = wav(`../fixtures/${name}.wav`);
    const opts = name === 'mic10s' ? { thrAbs: 0.01 } : {};
    const a = analyzeSamples(x, sr, opts), b = analyzeSamples(x, sr, { ...opts, secondStage: true });
    assert.equal(a.secondStage, false, name);
    assert.equal(b.secondStage, true, name);
    assert.equal(b.thr, a.thr, name + ': しきい値');
    assert.equal(b.feats.n, a.feats.n, name + ': 回数');
    assert.deepEqual(b.events.map(e => +e.f0.toFixed(1)), a.events.map(e => +e.f0.toFixed(1)), name + ': f0');
    assert.deepEqual(b.feats, a.feats, name + ': feats');
    // lab の secondStage() の n・n2 とも一致
    const s = secondStage(x, sr, { thrAbs: opts.thrAbs ?? 0.004 });
    assert.equal(s.n, a.feats.n, name + ': lab n'); assert.equal(s.n2, b.feats.n, name + ': lab n2');
  }
});

test('secondStage: 声が塊いっぱいに続く合成音は 既定 0 回 → 2 段目で 1 回以上（lab の n2 と一致）、しきい値はピークの半分で頭打ち、長い 1 声', async () => {
  const { secondStage } = await import('../lab/thrcap.mjs');
  const x = longVoice();
  const a = analyzeSamples(x, SR2, { thrAbs: 0.01 });
  assert.equal(a.feats.n, 0, '本体は しきい値 ≥ ピーク で 0 回');
  assert.ok(a.thr >= a.peak, `thr ${a.thr} ≥ peak ${a.peak}`);
  const b = analyzeSamples(x, SR2, { thrAbs: 0.01, secondStage: true });
  assert.ok(b.feats.n >= 1, '2 段目で拾える: ' + b.feats.n);
  assert.ok(Math.abs(b.thr - b.peak * 0.5) < 1e-9, '2 段目の しきい値 = ピーク × 0.5（20% 点 × 4 の頭打ち）');
  assert.equal(b.peak, a.peak);
  const s = secondStage(x, SR2, { thrAbs: 0.01 });
  assert.equal(s.n, 0); assert.equal(s.n2, b.feats.n, 'lab の n2 と同じ');
  assert.ok(b.feats.dur > 1.0, '長い 1 声として拾う: ' + b.feats.dur);
  assert.ok(b.feats.f0 > 380 && b.feats.f0 < 420, 'f0 ' + b.feats.f0);
  // 判定も出る（ルールの合計は 6 つとも数字）
  const r = rules(b.feats);
  assert.equal(Object.keys(r).length, 6);
  for (const v of Object.values(r)) assert.ok(Number.isFinite(v));
  // 2 段目は「頭打ち」だけ: 絶対しきい値・ピーク × 0.18 の下限は従来どおり（無音は 2 段目でも 0 回）
  assert.equal(analyzeSamples(wav('../fixtures/silence.wav').x, 44100, { secondStage: true }).feats.n, 0);
});

test('continuedNote（2 段目の一言、表示だけ）: 2 段目で拾った塊には「声が続いていました（x.x秒）」、従来の塊・0 回・2 段目でも 0 回なら null。explain の中身は変えない', () => {
  const x = longVoice();
  const b = analyzeSamples(x, SR2, { thrAbs: 0.01, secondStage: true });
  const note = continuedNote(b);
  assert.ok(note, '2 段目で拾えた塊には一言が付く');
  const m = note.match(/^声が続いていました（(\d+\.\d)秒）/);
  assert.ok(m, note);
  const longest = Math.max(...b.events.map(e => e.dur));
  assert.equal(m[1], longest.toFixed(1), 'いちばん長い声の秒数');
  assert.ok(longest > 1.0);
  // 従来の塊（fixtures の連吠え）は secondStage false → null。secondStage: true でも 1 段目と同じに拾えた塊には app.js が掛けないが、関数としては flag を見るだけ
  const bark = wav('../fixtures/bark4.wav');
  assert.equal(continuedNote(analyzeSamples(bark.x, bark.sr)), null);
  // 0 回（無音）は 2 段目でも null
  const sil = wav('../fixtures/silence.wav');
  assert.equal(continuedNote(analyzeSamples(sil.x, sil.sr, { secondStage: true })), null);
  assert.equal(continuedNote(null), null);
  // 判定の「なぜ」（explain）は 2 段目かどうかで変わらない（数字は同じ特徴量から）
  const k = Object.entries(rules(b.feats)).sort((p, q) => q[1] - p[1])[0][0];
  assert.deepEqual(explain(b.feats, k, []), explain({ ...b.feats }, k, []));
});

test('noBarkHint（録音ファイルで 0 回のときの一言、表示だけ）: 音は大きいのに しきい値 がピークに迫る鳴きっぱなしは「切れ目が見つかりません」、無音・小さい音は従来どおり「近くで」、声があれば null', () => {
  // 鳴きっぱなし（塊いっぱいに声が続く合成音、ピーク −14 dBFS 前後）: 録音ファイルの既定の しきい値 でも 0 回で、しきい値 ≥ ピーク
  const cont = analyzeSamples(longVoice(), SR2);
  assert.equal(cont.feats.n, 0);
  assert.ok(cont.peak >= 0.02 && cont.thr >= cont.peak * 0.7, `peak ${cont.peak} thr ${cont.thr}`);
  assert.equal(noBarkHint(cont), NO_BARK_CONTINUOUS);
  assert.match(NO_BARK_CONTINUOUS, /切れ目が見つかりません/);
  // 無音: ピークが小さいので「近くで」（E2E の無音ファイルの確認「近く」もこの文）
  const sil = analyzeSamples(wav('../fixtures/silence.wav').x, 44100);
  assert.equal(sil.feats.n, 0);
  assert.equal(noBarkHint(sil), NO_BARK_QUIET);
  assert.match(NO_BARK_QUIET, /近く/);
  // 小さすぎる鳴きっぱなし（ピーク −46 dBFS 以下）は「大きめに録って」が正しい側
  const faint = analyzeSamples(longVoice({ amp: 0.005 }), SR2);
  assert.equal(faint.feats.n, 0);
  assert.ok(faint.peak < 0.02);
  assert.equal(noBarkHint(faint), NO_BARK_QUIET);
  // 声があれば null（fixtures 3 本）。2 段目で拾えた塊も null
  for (const name of ['bark4', 'howl', 'mic10s']) { const { x, sr } = wav(`../fixtures/${name}.wav`); assert.equal(noBarkHint(analyzeSamples(x, sr)), null, name); }
  assert.equal(noBarkHint(analyzeSamples(longVoice(), SR2, { secondStage: true })), null);
  assert.equal(noBarkHint(null), null);
});
