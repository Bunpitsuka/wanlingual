// collect.js の単体テスト（docs/backend-design.md 2・4 節）。
// 目的: 送る 1 件に「音声・名前が入る余地が無い」（キーの一覧が固定、8 つ以外の特徴量は捨てる）こと、
// 端末とサーバーで同じ validate() が設計の範囲をはねること、送信先 URL が空なら collectUrl() が null になること。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FORMAT_VERSION, FEAT_KEYS, LABEL_KEYS, PAYLOAD_KEYS, FEAT_RANGE, MAX_BYTES, QUEUE_MAX,
  roundHour, newId, collectUrl, buildPayload, validate, pushQueue,
} from '../../app/js/collect.js';
import { CATS, predict, top } from '../../app/js/classify.js';
import { analyzeSamples } from '../../app/js/features.js';

function wav(path) {
  const b = readFileSync(new URL(path, import.meta.url));
  const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22);
  let off = 12; while (b.toString('ascii', off, off + 4) !== 'data') off += 8 + b.readUInt32LE(off + 4);
  const len = b.readUInt32LE(off + 4) / 2 / ch, x = new Float32Array(len);
  for (let i = 0; i < len; i++) x[i] = b.readInt16LE(off + 8 + i * 2 * ch) / 32768;
  return { x, sr };
}

const ID = '7a9c1f0e-3b2d-4c5a-9e8f-0123456789ab';
const DEV = 'f31e2d4c-5b6a-4789-8abc-def012345678';
const NOW = Date.UTC(2026, 11, 17, 10, 37, 42, 123); // 2026-12-17T10:37:42.123Z

/** bark4.wav を本体と同じ手順で判定して、label() の時点で手元にあるものをそろえる */
function fromFixture(extra = {}) {
  const { x, sr } = wav('../fixtures/bark4.wav');
  const a = analyzeSamples(x, sr);
  const s = predict(a.feats, []);
  return buildPayload({ feats: a.feats, label: 'alarm', pred: top(s).k, scores: s, src: 'mic', secondStage: a.secondStage, dog: 0.864, nSamples: 7, now: NOW, app: 'wl-v20', dev: DEV, id: ID, ...extra });
}

test('collect: 気持ちの 6 キーは classify.js の CATS と同じ、特徴量のキーは features.js の feats と同じ 8 つ', () => {
  assert.deepEqual(LABEL_KEYS, CATS.map(c => c.k));
  const { x, sr } = wav('../fixtures/bark4.wav');
  assert.deepEqual(Object.keys(analyzeSamples(x, sr).feats), FEAT_KEYS);
  assert.deepEqual(Object.keys(FEAT_RANGE), FEAT_KEYS);
});

test('collect: buildPayload は PAYLOAD_KEYS の順で固定、f は 8 つだけ、余計なもの（波形・名前・履歴）は入らない', () => {
  // 音声の配列・犬の名前・メール・履歴まるごと を feats に混ぜても捨てられる
  const junk = { rms: new Float32Array(100), events: [{ f0: 1 }], dog: 'モカ', email: 'a@example.com', samples: [1, 2, 3] };
  const p = fromFixture({ feats: { ...wavFeats(), ...junk } });
  assert.deepEqual(Object.keys(p), PAYLOAD_KEYS);
  assert.deepEqual(Object.keys(p.f), FEAT_KEYS);
  const json = JSON.stringify(p);
  for (const w of ['rms', 'events', 'モカ', 'example.com', 'samples']) assert.ok(!json.includes(w), `${w} が入らない`);
  assert.equal(p.v, FORMAT_VERSION);
  assert.equal(p.id, ID); assert.equal(p.dev, DEV); assert.equal(p.app, 'wl-v20');
  assert.equal(p.label, 'alarm'); assert.ok(LABEL_KEYS.includes(p.pred)); assert.equal(p.src, 'mic');
  assert.equal(p.second, false); assert.equal(p.dog, 0.86); assert.equal(p.nSamples, 7);
  assert.deepEqual(Object.keys(p.scores), LABEL_KEYS);
  assert.ok(Math.abs(Object.values(p.scores).reduce((a, b) => a + b, 0) - 1) < 0.04, '6 つの % は 2 桁に丸めても合計 ≈ 1');
  assert.ok(json.length < 500, `1 件は約 400 バイト: ${json.length}`);
});

function wavFeats() { const { x, sr } = wav('../fixtures/bark4.wav'); return analyzeSamples(x, sr).feats; }

test('collect: 時刻は 1 時間単位に切り捨て（分・秒・ミリ秒は送らない）、数字は丸める', () => {
  assert.equal(roundHour(NOW), '2026-12-17T10:00:00Z');
  assert.equal(roundHour(Date.UTC(2026, 0, 1, 0, 59, 59, 999)), '2026-01-01T00:00:00Z');
  assert.equal(roundHour(Date.UTC(2026, 0, 1, 23, 0, 0, 0)), '2026-01-01T23:00:00Z');
  const p = buildPayload({ feats: { n: 4.0, dur: 0.123456, gap: 0.4249, f0: 612.34, cent: 1540.26, gapCv: 0.31199, durCv: 0.2, lvlDrop: 1.2345 }, label: 'play', pred: 'play', src: 'file', now: NOW, app: 'wl-v20', id: ID });
  assert.deepEqual(p.f, { n: 4, dur: 0.123, gap: 0.425, f0: 612.3, cent: 1540.3, gapCv: 0.312, durCv: 0.2, lvlDrop: 1.235 });
  assert.equal(p.t, '2026-12-17T10:00:00Z');
  // 省略したものの既定値: scores / dog / nSamples / dev は null、second は false
  assert.equal(p.scores, null); assert.equal(p.dog, null); assert.equal(p.nSamples, null); assert.equal(p.dev, null); assert.equal(p.second, false);
  // 特徴量に NaN・文字列が来ても 0 にして形を崩さない
  const q = buildPayload({ feats: { n: NaN, f0: 'x' }, label: 'play', pred: 'play', src: 'mic', now: NOW, app: 'wl-v20', id: ID });
  assert.deepEqual(q.f, { n: 0, dur: 0, gap: 0, f0: 0, cent: 0, gapCv: 0, durCv: 0, lvlDrop: 0 });
  assert.equal(validate(q).ok, false, 'n=0 は validate がはねる（声の無い件は送らない）');
});

test('collect: 本体の判定から作った 1 件は validate を通る（dev 無し・scores 無し・2 段目・録音ファイルも）', () => {
  assert.deepEqual(validate(fromFixture()), { ok: true, errors: [] });
  assert.equal(validate(fromFixture({ dev: null, scores: null, dog: null, nSamples: null })).ok, true);
  assert.equal(validate(fromFixture({ src: 'file', secondStage: true, pred: null })).ok, true);
  assert.equal(validate(fromFixture({ id: undefined })).ok, true, 'id を省略すると newId() の UUID');
});

test('collect: validate は設計の範囲外をはねる（未知のキー・範囲・ラベル・時刻の形・大きさ）', () => {
  const base = fromFixture();
  const err = (patch, want) => {
    const p = typeof patch === 'function' ? patch(structuredClone(base)) : { ...base, ...patch };
    const r = validate(p);
    assert.equal(r.ok, false, JSON.stringify(patch));
    assert.ok(r.errors.some(e => e === want || e.startsWith(want)), `${want} が理由に入る: ${r.errors}`);
  };
  err({ audio: [0.1, 0.2] }, 'unknown-key:audio');            // 音声の配列を足しても受けない
  err({ email: 'a@example.com' }, 'unknown-key:email');       // 連絡先も
  err(p => { delete p.label; return p; }, 'missing:label');
  err({ v: 2 }, 'v');
  err({ id: 'abc' }, 'id');
  err({ dev: 'not-a-uuid' }, 'dev');
  err({ t: '2026-12-17T10:37:42Z' }, 't');                    // 分・秒が残っている
  err({ t: '2026-12-17T10:00:00.000Z' }, 't');
  err({ t: '2026-13-17T10:00:00Z' }, 't');
  err({ app: 'v19' }, 'app');
  err(p => { p.f.mfcc3 = 1; return p; }, 'unknown-feat:mfcc3'); // 9 本目は FORMAT_VERSION を上げてから
  err(p => { delete p.f.lvlDrop; return p; }, 'f.lvlDrop');
  err(p => { p.f.n = 0; return p; }, 'f.n');
  err(p => { p.f.n = 2.5; return p; }, 'f.n');
  err(p => { p.f.n = 201; return p; }, 'f.n');
  err(p => { p.f.f0 = 2001; return p; }, 'f.f0');
  err(p => { p.f.cent = -1; return p; }, 'f.cent');
  err(p => { p.f.lvlDrop = 41; return p; }, 'f.lvlDrop');
  err(p => { p.f.dur = NaN; return p; }, 'f.dur');
  err({ label: 'happy' }, 'label');
  err({ label: null }, 'label');
  err({ pred: 'x' }, 'pred');
  err({ scores: { alarm: 1 } }, 'scores');
  err(p => { p.scores.play = 1.5; return p; }, 'scores.play');
  err({ src: 'upload' }, 'src');
  err({ second: 1 }, 'second');
  err({ dog: 1.2 }, 'dog');
  err({ nSamples: -1 }, 'nSamples');
  err({ nSamples: 1.5 }, 'nSamples');
  assert.deepEqual(validate(null), { ok: false, errors: ['not-object'] });
  assert.equal(validate([]).ok, false);
  assert.equal(validate('{}').ok, false);
  // 大きさ: キーと文字列の形が全部固定なので、validate を通る 1 件は数字をどれだけ細かくしても 2 KB に届かない（上限は Worker が生の本文を切るための保険）。
  // ここでは上限の値と「設計どおり 1 件は上限の 1/4 以下」だけ固定する
  assert.equal(MAX_BYTES, 2048);
  assert.ok(JSON.stringify(base).length < MAX_BYTES / 4, `設計どおり 1 件は上限の 1/4 以下: ${JSON.stringify(base).length}`);
  const fine = structuredClone(base);
  for (const k of FEAT_KEYS) if (k !== 'n') fine.f[k] = 1 / 3; // 0.3333333333333333（どの範囲にも入る）
  for (const k of LABEL_KEYS) fine.scores[k] = 1 / 6;
  assert.equal(validate(fine).ok, true, '数字が長くても通る（2 KB には届かない）');
});

test('collect: collectUrl は https の URL のときだけ返す。app/collect.json はいま空（＝トグルも送信も出ない）', () => {
  const cfg = JSON.parse(readFileSync(new URL('../../app/collect.json', import.meta.url), 'utf8'));
  assert.equal(typeof cfg.url, 'string');
  if (cfg.url === '') assert.equal(collectUrl(cfg), null, 'URL が空なら null');
  else assert.equal(collectUrl(cfg), cfg.url, 'URL を入れたら（社長の手で）そのまま使う');
  assert.equal(collectUrl(null), null);
  assert.equal(collectUrl({}), null);
  assert.equal(collectUrl({ url: '   ' }), null);
  assert.equal(collectUrl({ url: 'http://example.workers.dev/v1/samples' }), null, 'http は不可');
  assert.equal(collectUrl({ url: 'javascript:alert(1)' }), null);
  assert.equal(collectUrl({ url: 'https://wanlingual-collect.example.workers.dev/v1/samples' }), 'https://wanlingual-collect.example.workers.dev/v1/samples');
});

test('collect: newId は UUID の形、pushQueue は上限で古い順に捨て、同じ id は 1 つだけ', () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  assert.ok(re.test(newId()));
  assert.notEqual(newId(), newId());
  // crypto.randomUUID が無い端末の道（乱数を固定）
  const saved = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  try {
    let i = 0; const seq = [0.1, 0.5, 0.9, 0.3];
    const id = newId(() => seq[i++ % seq.length]);
    assert.ok(re.test(id), id);
  } finally { Object.defineProperty(globalThis, 'crypto', { value: saved, configurable: true }); }

  let q = [];
  for (let k = 0; k < QUEUE_MAX + 5; k++) q = pushQueue(q, { id: `id-${k}` });
  assert.equal(q.length, QUEUE_MAX);
  assert.equal(q[0].id, 'id-5', '古い 5 件が捨てられる');
  assert.equal(q[q.length - 1].id, `id-${QUEUE_MAX + 4}`);
  const q2 = pushQueue(q, { id: 'id-10', again: true });
  assert.equal(q2.length, QUEUE_MAX, '同じ id を足しても増えない');
  assert.equal(q2.filter(x => x.id === 'id-10').length, 1);
  assert.equal(q2[q2.length - 1].again, true, '新しい方が残る');
  assert.deepEqual(pushQueue(undefined, { id: 'a' }), [{ id: 'a' }]);
  assert.notEqual(pushQueue(q, { id: 'z' }), q, '元の配列は触らない（新しい配列を返す）');
});
