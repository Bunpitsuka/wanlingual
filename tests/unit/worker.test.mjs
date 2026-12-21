// worker/index.mjs の単体テスト（docs/backend-design.md 5・6 節、順番 2）。
// D1 の代わりに配列（memoryStore）、wrangler もアカウントも無しで、ハンドラを Node の Request で直接呼ぶ。
// 目的: 公開ページのオリジン以外は 403、validate が通らなければ 400、同じ id は 409、1 日の上限で 429、成功 201、
//       DELETE で端末の分だけ消える、export は token が合うときだけ CSV、stats は個別の行を返さず的中率だけ、行に IP・UA が入らない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ALLOWED_ORIGIN, DAILY_LIMIT, GROWN_MIN, CSV_COLUMNS,
  handle, memoryStore, ipCounter, rowFromPayload, computeStats, toCsv,
} from '../../worker/index.mjs';
import { buildPayload, validate, LABEL_KEYS, FEAT_KEYS } from '../../app/js/collect.js';
import { analyzeSamples } from '../../app/js/features.js';
import { predict, top } from '../../app/js/classify.js';

function wav(path) {
  const b = readFileSync(new URL(path, import.meta.url));
  const sr = b.readUInt32LE(24), ch = b.readUInt16LE(22);
  let off = 12; while (b.toString('ascii', off, off + 4) !== 'data') off += 8 + b.readUInt32LE(off + 4);
  const len = b.readUInt32LE(off + 4) / 2 / ch, x = new Float32Array(len);
  for (let i = 0; i < len; i++) x[i] = b.readInt16LE(off + 8 + i * 2 * ch) / 32768;
  return { x, sr };
}

const NOW = Date.UTC(2026, 11, 19, 3, 25, 0); // 2026-12-19T03:25:00Z（サーバー時刻）
const DEV = 'f31e2d4c-5b6a-4789-8abc-def012345678';
const uuid = i => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const BASE = 'https://collect.example.workers.dev';

let fixtureFeats, fixtureScores;
function payload(extra = {}) {
  if (!fixtureFeats) {
    const { x, sr } = wav('../fixtures/bark4.wav');
    fixtureFeats = analyzeSamples(x, sr).feats;
    fixtureScores = predict(fixtureFeats, []);
  }
  return buildPayload({ feats: fixtureFeats, label: 'alarm', pred: top(fixtureScores).k, scores: fixtureScores, src: 'mic', dog: 0.86, nSamples: 7, now: NOW - 3600_000, app: 'wl-v20', dev: DEV, id: uuid(1), ...extra });
}

function post(body, { origin = ALLOWED_ORIGIN, ip, headers = {} } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const h = { 'content-type': 'application/json', ...headers };
  if (origin !== null) h.origin = origin;
  if (ip) h['cf-connecting-ip'] = ip;
  return new Request(`${BASE}/v1/samples`, { method: 'POST', headers: h, body: text });
}
const get = (path, origin) => new Request(`${BASE}${path}`, { method: 'GET', headers: origin ? { origin } : {} });
const del = (q, origin = ALLOWED_ORIGIN) => new Request(`${BASE}/v1/samples${q}`, { method: 'DELETE', headers: { origin } });

test('worker: POST は公開ページのオリジンからの正しい 1 件だけ 201、行には IP・UA・分秒が入らない', async () => {
  const store = memoryStore();
  const p = payload();
  assert.ok(validate(p).ok);
  const res = await handle(post(p, { ip: '203.0.113.9', headers: { 'user-agent': 'Mozilla/5.0 (Test)' } }), {}, store, { now: NOW });
  assert.equal(res.status, 201);
  assert.equal(await res.text(), '', '本文は空');
  assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(store.rows.length, 1);
  const row = store.rows[0];
  assert.deepEqual(Object.keys(row).sort(), [...CSV_COLUMNS].sort(), '行の列は CSV_COLUMNS（= schema.sql）と同じ');
  const json = JSON.stringify(row);
  for (const w of ['203.0.113', 'Mozilla', 'Test']) assert.ok(!json.includes(w), `${w} が行に入らない`);
  assert.equal(row.received, '2026-12-19T03:00:00Z', 'received は 1 時間単位');
  assert.equal(row.t, '2026-12-19T02:00:00Z');
  assert.equal(row.label, 'alarm'); assert.equal(row.src, 'mic'); assert.equal(row.second, 0); assert.equal(row.dog, 0.86); assert.equal(row.n_samples, 7);
  assert.equal(row.n, p.f.n); assert.equal(row.lvl_drop, p.f.lvlDrop); assert.equal(row.gap_cv, p.f.gapCv);
  assert.deepEqual(Object.keys(JSON.parse(row.scores)), LABEL_KEYS);
});

test('worker: オリジン違い・無しは 403、OPTIONS は公開ページだけ 204', async () => {
  const store = memoryStore();
  for (const origin of ['https://evil.example', 'http://bunpitsuka.github.io', null]) {
    const res = await handle(post(payload(), { origin }), {}, store, { now: NOW });
    assert.equal(res.status, 403, `origin=${origin}`);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }
  assert.equal(store.rows.length, 0, '1 件も保存されない');
  const ok = await handle(new Request(`${BASE}/v1/samples`, { method: 'OPTIONS', headers: { origin: ALLOWED_ORIGIN } }), {}, store);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-methods'), 'POST, DELETE, OPTIONS');
  const ng = await handle(new Request(`${BASE}/v1/samples`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }), {}, store);
  assert.equal(ng.status, 403);
});

test('worker: 検査が通らない 1 件は 400 で理由つき（音声・メール・範囲外・壊れた JSON・2 KB 超は 413）、保存されない', async () => {
  const store = memoryStore();
  const cases = [
    [{ ...payload(), audio: [0.1, 0.2] }, 'unknown-key:audio'],
    [{ ...payload(), email: 'a@example.com' }, 'unknown-key:email'],
    [{ ...payload(), f: { ...payload().f, f0: 5000 } }, 'f.f0'],
    [{ ...payload(), label: 'happy' }, 'label'],
    [{ ...payload(), v: 2 }, 'v'],
    [{ ...payload(), t: '2026-12-19T02:17:00Z' }, 't'],
  ];
  for (const [p, reason] of cases) {
    const res = await handle(post(p), {}, store, { now: NOW });
    assert.equal(res.status, 400, reason);
    const body = await res.json();
    assert.ok(body.errors.includes(reason), `${reason}: ${body.errors}`);
  }
  const broken = await handle(post('{"v":1,'), {}, store, { now: NOW });
  assert.equal(broken.status, 400); assert.deepEqual((await broken.json()).errors, ['json']);
  const big = await handle(post({ ...payload(), pad: 'x'.repeat(3000) }), {}, store, { now: NOW });
  assert.equal(big.status, 413);
  assert.equal(store.rows.length, 0);
});

test('worker: 同じ id の再送は 409（端末はキューから消してよい）、違う id は 201', async () => {
  const store = memoryStore();
  assert.equal((await handle(post(payload()), {}, store, { now: NOW })).status, 201);
  assert.equal((await handle(post(payload()), {}, store, { now: NOW })).status, 409);
  assert.equal((await handle(post(payload({ id: uuid(2) })), {}, store, { now: NOW })).status, 201);
  assert.equal(store.rows.length, 2);
});

test('worker: 1 日の上限 300 件は dev ごと（D1 で数える）と IP ごと（メモリで数えるだけ）、日付が変わればまた受ける', async () => {
  const store = memoryStore();
  for (let i = 0; i < DAILY_LIMIT; i++) store.rows.push(rowFromPayload(payload({ id: uuid(100 + i) }), NOW));
  const res = await handle(post(payload({ id: uuid(999) })), {}, store, { now: NOW });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '3600');
  // 別の端末は通る
  assert.equal((await handle(post(payload({ id: uuid(998), dev: uuid(7) })), {}, store, { now: NOW })).status, 201);
  // dev 無し（付けない案）でも IP で数える
  const ips = ipCounter();
  const ip = '198.51.100.7';
  for (let i = 0; i < DAILY_LIMIT; i++) ips.bump(ip, '2026-12-19');
  const byIp = await handle(post(payload({ id: uuid(997), dev: null }), { ip }), {}, store, { now: NOW, ips });
  assert.equal(byIp.status, 429);
  // 翌日は dev も IP も数え直し
  const tomorrow = NOW + 86400_000;
  assert.equal((await handle(post(payload({ id: uuid(996) }), { ip }), {}, store, { now: tomorrow, ips })).status, 201);
  assert.equal(ips.get(ip, '2026-12-20'), 1);
});

test('worker: DELETE /v1/samples?dev= はその端末の分だけ消す（UUID でなければ 400、オリジン違いは 403）', async () => {
  const store = memoryStore();
  store.rows.push(rowFromPayload(payload({ id: uuid(1) }), NOW), rowFromPayload(payload({ id: uuid(2) }), NOW), rowFromPayload(payload({ id: uuid(3), dev: uuid(9) }), NOW));
  const res = await handle(del(`?dev=${DEV}`), {}, store);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { deleted: 2 });
  assert.equal(store.rows.length, 1); assert.equal(store.rows[0].dev, uuid(9));
  assert.equal((await handle(del('?dev=abc'), {}, store)).status, 400);
  assert.equal((await handle(del(`?dev=${uuid(9)}`, 'https://evil.example'), {}, store)).status, 403);
  assert.equal(store.rows.length, 1);
});

test('worker: export は token が合うときだけ CSV、EXPORT_TOKEN が無ければ誰にも返さない', async () => {
  const store = memoryStore();
  store.rows.push(rowFromPayload(payload(), NOW), rowFromPayload(payload({ id: uuid(2), scores: null, dog: null, dev: null }), NOW));
  assert.equal((await handle(get('/v1/export?token=secret1'), {}, store)).status, 403, 'EXPORT_TOKEN 未設定');
  const env = { EXPORT_TOKEN: 'secret1' };
  assert.equal((await handle(get('/v1/export?token=secret2'), env, store)).status, 403);
  assert.equal((await handle(get('/v1/export'), env, store)).status, 403);
  const res = await handle(get('/v1/export?token=secret1'), env, store, { now: NOW });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /wanlingual-samples-2026-12-19\.csv/);
  const csv = await res.text();
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.ok(lines[1].includes(`"${JSON.stringify(JSON.parse(store.rows[0].scores)).replace(/"/g, '""')}"`), 'scores の JSON は引用符を二重にして 1 列');
  const cols2 = lines[2].split(',');
  assert.equal(cols2[1], '', 'dev が null なら空');
  assert.equal(cols2[cols2.length - 1], '', 'scores が null なら空');
  assert.equal(cols2.length, CSV_COLUMNS.length);
});

test('worker: stats は件数・内訳・mic の的中率・育った後の的中率だけ（個別の行・id・dev は返さない）', async () => {
  const store = memoryStore();
  const mk = (i, label, pred, extra = {}) => rowFromPayload(payload({ id: uuid(i), label, pred, ...extra }), NOW);
  store.rows.push(
    mk(1, 'alarm', 'alarm'), mk(2, 'alarm', 'play'), mk(3, 'play', 'play', { nSamples: 12 }), mk(4, 'lonely', 'threat', { nSamples: 15, secondStage: true }),
    mk(5, 'demand', 'demand', { src: 'file' }), mk(6, 'excited', null, { dog: 0.1, dev: uuid(8) }),
  );
  const s = computeStats(store.rows);
  assert.equal(s.total, 6);
  assert.deepEqual(s.bySrc, { mic: 5, file: 1 });
  assert.deepEqual(s.byLabel, { alarm: 2, threat: 0, demand: 1, play: 1, lonely: 1, excited: 1 });
  assert.deepEqual(s.mic, { n: 5, hits: 2, hitRate: 0.4, enough: false }, 'file の当たりは分子にも分母にも入れない');
  assert.deepEqual(s.grown, { min: GROWN_MIN, n: 2, hits: 1, hitRate: 0.5 });
  assert.equal(s.second, 1);
  assert.deepEqual(s.dog, { known: 6, low: 1 });
  assert.equal(s.devices, 2);
  assert.deepEqual(s.apps, { 'wl-v20': 6 });
  assert.equal(s.chance, 0.167);
  assert.deepEqual(computeStats([]).mic, { n: 0, hits: 0, hitRate: null, enough: false }, '0 件なら的中率は null（0% ではない）');
  const res = await handle(get('/v1/stats'), {}, store);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'stats は公開してよい数字だけなので誰でも読める');
  const text = await res.text();
  assert.deepEqual(JSON.parse(text), s);
  for (const w of [uuid(1), uuid(8), DEV, '"f0"', 'lvl_drop']) assert.ok(!text.includes(w), `${w} は stats に出ない`);
});

test('worker: 知らないパスは 404、メソッド違いは 405、toCsv はカンマ・引用符・改行を正しく囲む', async () => {
  const store = memoryStore();
  assert.equal((await handle(get('/v1/other'), {}, store)).status, 404);
  assert.equal((await handle(get('/v1/samples', ALLOWED_ORIGIN), {}, store)).status, 405);
  assert.equal((await handle(new Request(`${BASE}/v1/stats`, { method: 'POST' }), {}, store)).status, 405);
  const csv = toCsv([{ id: 'a,b', dev: 'say "hi"', t: 'x\ny', received: null, app: 'wl-v20', label: 'alarm', pred: null, src: 'mic', second: 0, dog: 0.5, n_samples: null, n: 4, dur: 0.1, gap: 0.4, f0: 600, cent: 1500, gap_cv: 0.3, dur_cv: 0.2, lvl_drop: 1.2, scores: null }]);
  assert.equal(csv.split('\r\n')[1], '"a,b","say ""hi""","x\ny",,wl-v20,alarm,,mic,0,0.5,,4,0.1,0.4,600,1500,0.3,0.2,1.2,');
  assert.equal(FEAT_KEYS.length, 8);
});

test('worker: wrangler.toml の雛形は index.mjs・README と合い、ID・合言葉は空（まだデプロイできない形）', () => {
  const dir = new URL('../../worker/', import.meta.url);
  const toml = readFileSync(new URL('wrangler.toml', dir), 'utf8');
  // 1 行 1 項目の素朴な読み（key = value、[section] / [[section]]。コメントは捨てる）。wrangler は要らない
  const conf = {}; let sec = '';
  for (const raw of toml.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const s = line.match(/^\[\[?([\w.]+)\]\]?$/);
    if (s) { sec = s[1]; continue; }
    const kv = line.match(/^(\w+)\s*=\s*(.+)$/);
    assert.ok(kv, `読めない行: ${raw}`);
    const v = kv[2].trim();
    conf[(sec ? sec + '.' : '') + kv[1]] = v === 'true' ? true : v === 'false' ? false : v.replace(/^"(.*)"$/, '$1');
  }
  const index = readFileSync(new URL('index.mjs', dir), 'utf8');
  const readme = readFileSync(new URL('README.md', dir), 'utf8');
  assert.equal(conf.main, 'index.mjs');
  assert.ok(/\benv\.DB\b/.test(index) && conf['d1_databases.binding'] === 'DB', 'binding は index.mjs の env.DB と同じ名前');
  assert.equal(conf['d1_databases.database_id'], '', 'database_id は空（社長が d1 create してから書く）');
  assert.ok(readme.includes(`d1 create ${conf['d1_databases.database_name']}`), 'database_name は README の d1 create と同じ');
  assert.match(conf.compatibility_date, /^20\d\d-\d\d-\d\d$/);
  assert.ok(conf.compatibility_date <= new Date().toISOString().slice(0, 10), 'compatibility_date は未来の日付にしない');
  assert.equal(conf['observability.enabled'], false, 'ログは残さない');
  for (const k of ['account_id', 'EXPORT_TOKEN', 'vars.EXPORT_TOKEN', 'route', 'routes']) assert.ok(!(k in conf), `${k} は書かない`);
  assert.ok(!/EXPORT_TOKEN\s*=/.test(toml), '合言葉の値は toml に入れない（wrangler secret put）');
});
