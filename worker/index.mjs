// worker/index.mjs — 収集バックエンド（案 A: Cloudflare Workers + D1）の入口（docs/backend-design.md 5 節）。
//
// 2026-12-19 時点: **試作。デプロイしていない**（アカウント・置き場所は社長の判断＝設計書 7 節の 1）。
// ハンドラは「Request を受けて Response を返す」ふつうの関数で、保存先は store（D1 か、テストでは配列）に分けてあるので、
// wrangler もアカウントも無しに Node から直接呼んで単体テストできる（tests/unit/worker.test.mjs）。
// 端末側と同じ validate()（app/js/collect.js）で検査する。wrangler は相対 import をまとめて 1 本にするので、そのまま動く。
//
// 保存しないもの: IP アドレス（1 日の上限を数えるためにメモリで数えるだけ。D1 には書かない）、User-Agent、Cookie、本文以外の全部。
import { validate, MAX_BYTES, FEAT_KEYS, LABEL_KEYS, roundHour } from '../app/js/collect.js';

/** 公開ページのオリジン。これ以外からの POST / DELETE は 403（curl などの直叩きも同じ） */
export const ALLOWED_ORIGIN = 'https://bunpitsuka.github.io';

/** 1 つの端末（dev）または 1 つの IP から受け付ける 1 日の上限（UTC の日付ごと） */
export const DAILY_LIMIT = 300;

/** 「育った後」の目安（設計書 6 節: n_samples がこの値以上の件だけで的中率を出す） */
export const GROWN_MIN = 10;

/** CSV の列（D1 のテーブルと同じ順。export と単体テストで共有） */
export const CSV_COLUMNS = [
  'id', 'dev', 't', 'received', 'app', 'label', 'pred', 'src', 'second', 'dog', 'n_samples',
  'n', 'dur', 'gap', 'f0', 'cent', 'gap_cv', 'dur_cv', 'lvl_drop', 'scores',
];

const FEAT_COL = { n: 'n', dur: 'dur', gap: 'gap', f0: 'f0', cent: 'cent', gapCv: 'gap_cv', durCv: 'dur_cv', lvlDrop: 'lvl_drop' };

/** 検査済みの 1 件（payload）を D1 の 1 行の形にする。received はサーバー時刻を 1 時間に丸めたもの、t も丸め直す */
export function rowFromPayload(p, nowMs) {
  const row = {
    id: p.id, dev: p.dev ?? null, t: roundHour(Date.parse(p.t)), received: roundHour(nowMs), app: p.app,
    label: p.label, pred: p.pred ?? null, src: p.src, second: p.second ? 1 : 0, dog: p.dog ?? null, n_samples: p.nSamples ?? null,
  };
  for (const k of FEAT_KEYS) row[FEAT_COL[k]] = p.f[k];
  row.scores = p.scores ? JSON.stringify(p.scores) : null;
  return row;
}

/**
 * 保存先の interface（D1 でも配列でも同じ 4 つ）:
 *   has(id) → bool / insert(row) → void / countDev(dev, dayISO) → その端末が dayISO（YYYY-MM-DD、received の UTC 日付）に送った件数
 *   deleteDev(dev) → 消した件数 / all() → 行の配列（export・stats 用）
 * テストと wrangler dev --local の前段で使う「配列の保存先」。
 */
export function memoryStore(rows = []) {
  return {
    rows,
    async has(id) { return rows.some(r => r.id === id); },
    async insert(row) { rows.push({ ...row }); },
    async countDev(dev, day) { return rows.filter(r => r.dev === dev && r.received.startsWith(day)).length; },
    async deleteDev(dev) { const before = rows.length; for (let i = rows.length - 1; i >= 0; i--) if (rows[i].dev === dev) rows.splice(i, 1); return before - rows.length; },
    async all() { return rows.slice(); },
  };
}

/** D1 の保存先（worker/schema.sql のテーブル）。この作業環境では動かしていない＝wrangler dev --local で確かめてから使う */
export function d1Store(db) {
  const cols = CSV_COLUMNS;
  const insertSql = `INSERT INTO samples (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  return {
    async has(id) { return !!(await db.prepare('SELECT 1 FROM samples WHERE id = ?').bind(id).first()); },
    async insert(row) { await db.prepare(insertSql).bind(...cols.map(c => row[c] ?? null)).run(); },
    async countDev(dev, day) {
      const r = await db.prepare('SELECT COUNT(*) AS c FROM samples WHERE dev = ? AND received >= ? AND received < ?')
        .bind(dev, `${day}T00:00:00Z`, `${nextDay(day)}T00:00:00Z`).first();
      return r ? Number(r.c) : 0;
    },
    async deleteDev(dev) { const r = await db.prepare('DELETE FROM samples WHERE dev = ?').bind(dev).run(); return r?.meta?.changes ?? 0; },
    async all() { const r = await db.prepare(`SELECT ${cols.join(',')} FROM samples ORDER BY received, id`).all(); return r.results ?? []; },
  };
}

function nextDay(day) { return new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10); }

/** IP ごとの 1 日の件数をメモリで数えるだけの入れ物（D1 には書かない。isolate が入れ替われば消える＝上限は目安） */
export function ipCounter() {
  const m = new Map();
  return {
    bump(ip, day) { const k = `${day}|${ip}`; const c = (m.get(k) ?? 0) + 1; m.set(k, c); if (m.size > 10_000) { const old = [...m.keys()].filter(x => !x.startsWith(day)); for (const x of old) m.delete(x); } return c; },
    get(ip, day) { return m.get(`${day}|${ip}`) ?? 0; },
  };
}

/** 集計（設計書 6 節。公開してよい数字だけ、個別の行は返さない） */
export function computeStats(rows) {
  const byLabel = Object.fromEntries(LABEL_KEYS.map(k => [k, 0]));
  const bySrc = { mic: 0, file: 0 };
  const apps = {};
  let hits = 0, mic = 0, grownN = 0, grownHits = 0, second = 0, dogKnown = 0, dogLow = 0, devs = new Set();
  for (const r of rows) {
    if (r.label in byLabel) byLabel[r.label]++;
    if (r.src in bySrc) bySrc[r.src]++;
    apps[r.app] = (apps[r.app] ?? 0) + 1;
    if (r.second) second++;
    if (r.dog !== null && r.dog !== undefined) { dogKnown++; if (r.dog < 0.3) dogLow++; }
    if (r.dev) devs.add(r.dev);
    if (r.src === 'mic') {
      mic++;
      const hit = r.pred !== null && r.pred === r.label;
      if (hit) hits++;
      if (r.n_samples !== null && r.n_samples !== undefined && r.n_samples >= GROWN_MIN) { grownN++; if (hit) grownHits++; }
    }
  }
  const rate = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);
  return {
    total: rows.length, bySrc, byLabel, apps, devices: devs.size,
    mic: { n: mic, hits, hitRate: rate(hits, mic), enough: mic >= 20 },
    grown: { min: GROWN_MIN, n: grownN, hits: grownHits, hitRate: rate(grownHits, grownN) },
    second, dog: { known: dogKnown, low: dogLow },
    chance: Math.round((1 / LABEL_KEYS.length) * 1000) / 1000,
  };
}

/** CSV（RFC 4180 風: カンマ・改行・引用符を含む値だけ引用符で囲む。先頭行は列名） */
export function toCsv(rows) {
  const esc = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) lines.push(CSV_COLUMNS.map(c => esc(r[c])).join(','));
  return lines.join('\r\n') + '\r\n';
}

function corsHeaders(origin) {
  return origin === ALLOWED_ORIGIN
    ? { 'access-control-allow-origin': ALLOWED_ORIGIN, 'access-control-allow-methods': 'POST, DELETE, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' }
    : {};
}

function reply(status, body, origin, extra = {}) {
  const headers = { ...corsHeaders(origin), 'cache-control': 'no-store', ...extra };
  if (body !== null && typeof body === 'object') { headers['content-type'] = 'application/json; charset=utf-8'; body = JSON.stringify(body); }
  return new Response(body, { status, headers });
}

/** 定数時間に近い比較（export の token 用） */
function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 入口。request: Request / env: { EXPORT_TOKEN } / store: memoryStore() か d1Store(env.DB) / opts: { now, ips }（テスト用）
 *   OPTIONS            → 204（公開ページのオリジンだけ CORS）
 *   POST   /v1/samples → 201 空 / 400 { errors } / 403 / 409 / 413 / 429
 *   DELETE /v1/samples?dev=<uuid> → 200 { deleted }
 *   GET    /v1/export?token=<secret> → CSV（token が合うときだけ。EXPORT_TOKEN が未設定なら誰にも返さない）
 *   GET    /v1/stats   → JSON（公開してよい数字だけ）
 */
export async function handle(request, env = {}, store, opts = {}) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin') ?? '';
  const nowMs = opts.now ?? Date.now();
  const day = new Date(nowMs).toISOString().slice(0, 10);

  if (request.method === 'OPTIONS') return origin === ALLOWED_ORIGIN ? reply(204, null, origin) : reply(403, null, origin);

  if (url.pathname === '/v1/samples') {
    if (request.method === 'POST') {
      if (origin !== ALLOWED_ORIGIN) return reply(403, { error: 'origin' }, origin);
      const len = Number(request.headers.get('content-length') ?? 0);
      if (len > MAX_BYTES) return reply(413, { error: 'too-large' }, origin);
      let text;
      try { text = await request.text(); } catch { return reply(400, { errors: ['body'] }, origin); }
      if (new TextEncoder().encode(text).length > MAX_BYTES) return reply(413, { error: 'too-large' }, origin);
      let p;
      try { p = JSON.parse(text); } catch { return reply(400, { errors: ['json'] }, origin); }
      const v = validate(p);
      if (!v.ok) return reply(400, { errors: v.errors }, origin);
      // 1 日の上限: dev があれば dev で（D1 で数える）、IP はメモリで数えるだけ（保存しない）
      const ip = request.headers.get('cf-connecting-ip') ?? '';
      if (opts.ips && ip && opts.ips.get(ip, day) >= DAILY_LIMIT) return reply(429, { error: 'limit' }, origin, { 'retry-after': '3600' });
      if (p.dev && (await store.countDev(p.dev, day)) >= DAILY_LIMIT) return reply(429, { error: 'limit' }, origin, { 'retry-after': '3600' });
      if (await store.has(p.id)) return reply(409, { error: 'duplicate' }, origin);
      await store.insert(rowFromPayload(p, nowMs));
      if (opts.ips && ip) opts.ips.bump(ip, day);
      return reply(201, null, origin);
    }
    if (request.method === 'DELETE') {
      if (origin !== ALLOWED_ORIGIN) return reply(403, { error: 'origin' }, origin);
      const dev = url.searchParams.get('dev') ?? '';
      if (!UUID_RE.test(dev)) return reply(400, { errors: ['dev'] }, origin);
      const deleted = await store.deleteDev(dev);
      return reply(200, { deleted }, origin);
    }
    return reply(405, { error: 'method' }, origin, { allow: 'POST, DELETE, OPTIONS' });
  }

  if (url.pathname === '/v1/export') {
    if (request.method !== 'GET') return reply(405, { error: 'method' }, origin, { allow: 'GET' });
    if (!sameToken(url.searchParams.get('token') ?? '', env.EXPORT_TOKEN ?? '')) return reply(403, { error: 'token' }, origin);
    const rows = await store.all();
    return reply(200, toCsv(rows), origin, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="wanlingual-samples-${day}.csv"` });
  }

  if (url.pathname === '/v1/stats') {
    if (request.method !== 'GET') return reply(405, { error: 'method' }, origin, { allow: 'GET' });
    const rows = await store.all();
    return reply(200, computeStats(rows), origin, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' });
  }

  return reply(404, { error: 'not-found' }, origin);
}

/** Cloudflare Workers の入口（デプロイしたときだけ使われる。この作業環境では呼ばれない） */
const ips = ipCounter();
export default {
  async fetch(request, env) {
    return handle(request, env, d1Store(env.DB), { ips });
  },
};
