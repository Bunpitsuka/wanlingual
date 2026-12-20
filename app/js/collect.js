// collect.js — 「判定の改善に協力する（任意）」で送る 1 件を作る・検査する純粋関数（docs/backend-design.md 2・4 節）。
// 送るのは、飼い主が正解をタップした瞬間の「特徴量 8 つ・正解・判定・6 つの %」など数字と短い文字列だけ。
// 音声・波形・名前・連絡先が入る余地が無いように、キーの一覧（PAYLOAD_KEYS / FEAT_KEYS）を固定し、それ以外は捨てる・はねる。
// サーバー側（Worker）も同じ validate() を使う予定なので、このファイルは他のモジュールに依存しない。
//
// 2026-12-21 時点（設計の順番 3 のうちトグルを出さない部分）: app.js の label() の末尾から maybeCollect() が呼ばれるが、
// 送信先 URL が app/collect.json に無い間は collectUrl() が null で何もしない（fetch は 1 回も飛ばない。E2E で固定）。
// 同意（localStorage wl.collect、既定オフ）のトグルはまだ画面に無い＝文言（社長に聞くこと 3）が決まってから。初回稼働は社長が URL を入れたとき。

/** この形式のバージョン（サーバーは v が違う件を 400 ではねる） */
export const FORMAT_VERSION = 1;

/** 送る特徴量のキー（features.js の feats と同じ 8 つ。これ以外のキーは buildPayload() が捨てる） */
export const FEAT_KEYS = ['n', 'dur', 'gap', 'f0', 'cent', 'gapCv', 'durCv', 'lvlDrop'];

/** 気持ちの 6 キー（classify.js の CATS と同じ。単体テストで一致を固定。ここに写しているのは Worker から classify.js を読まずに済ませるため） */
export const LABEL_KEYS = ['alarm', 'threat', 'demand', 'play', 'lonely', 'excited'];

/** 送る 1 件のキー（この順番・この一覧で固定。増やすときは FORMAT_VERSION と相談） */
export const PAYLOAD_KEYS = ['v', 'id', 'dev', 't', 'app', 'f', 'label', 'pred', 'scores', 'src', 'second', 'dog', 'nSamples'];

/** 特徴量の許す範囲 [最小, 最大]（端末とサーバーで同じ。範囲外は送らない・受けない） */
export const FEAT_RANGE = {
  n: [1, 200], dur: [0, 10], gap: [0, 10], f0: [0, 2000], cent: [0, 8000], gapCv: [0, 10], durCv: [0, 10], lvlDrop: [0, 40],
};

/** 1 件の JSON の大きさの上限（バイト）。設計では約 400 バイト、Worker は 2 KB で切る */
export const MAX_BYTES = 2048;

/** 送れなかった件を端末に置いておく上限（古い順に捨てる） */
export const QUEUE_MAX = 50;

const SRC = ['mic', 'file'];
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/;
const APP_RE = /^wl-v\d{1,4}$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fin = v => typeof v === 'number' && Number.isFinite(v);
const round = (v, d) => { const m = 10 ** d; return Math.round(v * m) / m; };

/** 時刻（ミリ秒）を 1 時間単位に切り捨てた ISO 文字列（UTC、例 2026-12-17T10:00:00Z）。分・秒は送らない */
export function roundHour(ms) {
  const h = 3600_000;
  return new Date(Math.floor(ms / h) * h).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** 1 件ごとの乱数 ID（UUID v4）。crypto.randomUUID が無い古い端末では Math.random で同じ形を作る */
export function newId(rnd = Math.random) {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const hex = n => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${(8 + Math.floor(rnd() * 4)).toString(16)}${hex(3)}-${hex(12)}`;
}

/** 送信先 URL。設定（app/collect.json の中身）に https の URL が無ければ null ＝ トグルも送信も出さない */
export function collectUrl(cfg) {
  const u = cfg && typeof cfg.url === 'string' ? cfg.url.trim() : '';
  return /^https:\/\/[^\s/]+\.[^\s/]+/.test(u) ? u : null;
}

/**
 * 送る 1 件を作る。入力は app.js の label(k) の時点で手元にあるもの。
 *   feats: analyzeSamples().feats（8 つ以外のキーは捨てる） / label: 教えた気持ち / pred: そのときの判定 1 位
 *   scores: predict() の戻り（6 つの %。無ければ null） / src: 'mic' | 'file' / secondStage: 2 段目で拾った塊か
 *   dog: 犬らしさ 0〜1（届いていなければ null） / nSamples: 教えた時点の学習件数 / now: Date.now()
 *   app: sw.js の VERSION（例 wl-v19） / dev: 端末 ID（付けない案では null） / id: 1 件ごとの UUID（省略時は newId()）
 * 戻り値のキーは PAYLOAD_KEYS の順で固定。ここでは検査しない（validate() が別にやる）。
 */
export function buildPayload({ feats, label, pred, scores, src, secondStage, dog, nSamples, now, app, dev, id } = {}) {
  const f = {};
  for (const k of FEAT_KEYS) {
    const v = feats && fin(feats[k]) ? feats[k] : 0;
    f[k] = k === 'n' ? Math.round(v) : k === 'f0' || k === 'cent' ? round(v, 1) : round(v, 3);
  }
  let sc = null;
  if (isObj(scores)) {
    sc = {};
    for (const k of LABEL_KEYS) sc[k] = fin(scores[k]) ? round(scores[k], 2) : 0;
  }
  return {
    v: FORMAT_VERSION,
    id: typeof id === 'string' ? id : newId(),
    dev: typeof dev === 'string' && dev ? dev : null,
    t: roundHour(fin(now) ? now : Date.now()),
    app: typeof app === 'string' ? app : '',
    f,
    label: typeof label === 'string' ? label : '',
    pred: typeof pred === 'string' ? pred : null,
    scores: sc,
    src: typeof src === 'string' ? src : '',
    second: !!secondStage,
    dog: fin(dog) ? round(dog, 2) : null,
    nSamples: fin(nSamples) ? Math.round(nSamples) : null,
  };
}

/**
 * 1 件の検査（端末は送る前に、サーバーは受けたときに、同じ関数で）。
 * 戻り値: { ok, errors: ['理由', ...] }。理由は短い英語のキー名（ログに出しても個人の情報を含まない）。
 */
export function validate(p) {
  const errors = [];
  const bad = m => errors.push(m);
  if (!isObj(p)) return { ok: false, errors: ['not-object'] };
  for (const k of Object.keys(p)) if (!PAYLOAD_KEYS.includes(k)) bad(`unknown-key:${k}`);
  for (const k of PAYLOAD_KEYS) if (!(k in p)) bad(`missing:${k}`);
  if (p.v !== FORMAT_VERSION) bad('v');
  if (typeof p.id !== 'string' || !ID_RE.test(p.id)) bad('id');
  if (!(p.dev === null || (typeof p.dev === 'string' && ID_RE.test(p.dev)))) bad('dev');
  if (typeof p.t !== 'string' || !HOUR_RE.test(p.t) || Number.isNaN(Date.parse(p.t))) bad('t');
  if (typeof p.app !== 'string' || !APP_RE.test(p.app)) bad('app');
  if (!isObj(p.f)) bad('f');
  else {
    for (const k of Object.keys(p.f)) if (!FEAT_KEYS.includes(k)) bad(`unknown-feat:${k}`);
    for (const k of FEAT_KEYS) {
      const v = p.f[k], [lo, hi] = FEAT_RANGE[k];
      if (!fin(v) || v < lo || v > hi || (k === 'n' && !Number.isInteger(v))) bad(`f.${k}`);
    }
  }
  if (!LABEL_KEYS.includes(p.label)) bad('label');
  if (!(p.pred === null || LABEL_KEYS.includes(p.pred))) bad('pred');
  if (p.scores !== null) {
    if (!isObj(p.scores)) bad('scores');
    else {
      const ks = Object.keys(p.scores);
      if (ks.length !== LABEL_KEYS.length || ks.some(k => !LABEL_KEYS.includes(k))) bad('scores');
      else for (const k of LABEL_KEYS) { const v = p.scores[k]; if (!fin(v) || v < 0 || v > 1) bad(`scores.${k}`); }
    }
  }
  if (!SRC.includes(p.src)) bad('src');
  if (typeof p.second !== 'boolean') bad('second');
  if (!(p.dog === null || (fin(p.dog) && p.dog >= 0 && p.dog <= 1))) bad('dog');
  if (!(p.nSamples === null || (Number.isInteger(p.nSamples) && p.nSamples >= 0 && p.nSamples <= 100_000))) bad('nSamples');
  if (errors.length === 0) {
    let bytes = Infinity;
    try { bytes = new TextEncoder().encode(JSON.stringify(p)).length; } catch { bad('json'); }
    if (bytes > MAX_BYTES) bad('too-large');
  }
  return { ok: errors.length === 0, errors };
}

/** 送れなかった件をキューに足す（新しい配列を返す。max を超えたら古い順に捨てる。同じ id は 1 つだけ） */
export function pushQueue(queue, item, max = QUEUE_MAX) {
  const q = (Array.isArray(queue) ? queue : []).filter(x => !(isObj(x) && isObj(item) && x.id === item.id));
  q.push(item);
  return q.length > max ? q.slice(q.length - max) : q;
}

// ---------- 端末側の配線（2026-12-21。順番 3 のうち、設定トグルを出さずにできる部分） ----------
// 同意（既定オフ）と送れなかった件のキューは localStorage。送信先 URL が無ければ何も起きない。
// localStorage・fetch は引数で差し替えられるようにして、単体テストは Node だけで通す。

/** 同意の保存キー（'1' のときだけ送る。既定は無い＝オフ） */
export const CONSENT_KEY = 'wl.collect';
/** 送れなかった件の保存キー（JSON の配列、QUEUE_MAX 件まで） */
export const QUEUE_KEY = 'wl.collect.queue';

const storage = () => { try { return globalThis.localStorage || null; } catch { return null; } };

/** 同意がオンか（既定オフ。URL が無ければ app.js はこれを見ずに return する） */
export function isEnabled(ls = storage()) { try { return ls?.getItem(CONSENT_KEY) === '1'; } catch { return false; } }
/** 同意を変える（トグルはまだ画面に無い。テストと、文言が決まったあとのトグルから呼ぶ） */
export function setEnabled(on, ls = storage()) { try { on ? ls?.setItem(CONSENT_KEY, '1') : ls?.removeItem(CONSENT_KEY); } catch {} }

/** app/collect.json を読んで送信先 URL（https）を返す。無い・壊れている・空 → null */
export async function loadConfig(url = './collect.json', fetchFn = globalThis.fetch) {
  try {
    const res = await fetchFn(url, { cache: 'no-cache' }); if (!res.ok) return null;
    return collectUrl(await res.json());
  } catch { return null; }
}

/** キューを読む（壊れていれば空）。検査に通らない件は読み捨てる＝古い形式が残っても送らない */
export function loadQueue(ls = storage()) {
  try {
    const q = JSON.parse(ls?.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(q) ? q.filter(p => validate(p).ok) : [];
  } catch { return []; }
}
export function saveQueue(queue, ls = storage()) {
  try { queue.length ? ls?.setItem(QUEUE_KEY, JSON.stringify(queue)) : ls?.removeItem(QUEUE_KEY); } catch {}
}

/**
 * 1 件を POST する。戻り値は 'sent'（2xx）／'drop'（409 の重複や 400・413 など、送り直しても通らない 4xx）／'retry'（ネット無し・5xx・429）。
 * 失敗しても例外は出さない。
 */
export async function send(url, payload, fetchFn = globalThis.fetch) {
  try {
    const res = await fetchFn(url, { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    if (res.ok) return 'sent';
    if (res.status === 429 || res.status >= 500) return 'retry';
    return 'drop';
  } catch { return 'retry'; }
}

/**
 * キューを古い順に送る。'retry' が出たらそこで止めて残りをそのまま返す（たぶんオフライン。次に教えたとき・次回起動時にもう一度）。
 * 戻り値は残ったキュー（新しい配列）。
 */
export async function flush(url, queue, fetchFn = globalThis.fetch) {
  const rest = [...(Array.isArray(queue) ? queue : [])];
  while (rest.length) {
    const r = await send(url, rest[0], fetchFn);
    if (r === 'retry') break;
    rest.shift();
  }
  return rest;
}

/**
 * app.js の label() の末尾から呼ぶ 1 本。順に、URL 無し → 何もしない／同意オフ → 何もしない／検査に通らない → 何もしない／
 * 送る（キューに溜まっていた分も）。画面には何も出さない（失敗しても toast を出さず、静かに次回へ）。
 * 戻り値はテスト用: 'no-url' | 'off' | 'invalid' | 'sent' | 'queued'。
 */
export async function maybeCollect(url, input, { ls = storage(), fetchFn = globalThis.fetch } = {}) {
  if (!url) return 'no-url';
  if (!isEnabled(ls)) return 'off';
  const p = buildPayload(input);
  if (!validate(p).ok) return 'invalid';
  const queue = pushQueue(loadQueue(ls), p);
  saveQueue(queue, ls); // 先に置いてから送る（送っている最中にページが閉じても次回に残る）
  const rest = await flush(url, queue, fetchFn);
  saveQueue(rest, ls);
  return rest.some(x => x.id === p.id) ? 'queued' : 'sent';
}

/** 起動時に、前に送れなかった分を送り直す（URL 無し・同意オフなら何もしない）。戻り値は残った件数 */
export async function resendQueued(url, { ls = storage(), fetchFn = globalThis.fetch } = {}) {
  if (!url || !isEnabled(ls)) return 0;
  const queue = loadQueue(ls);
  if (!queue.length) return 0;
  const rest = await flush(url, queue, fetchFn);
  saveQueue(rest, ls);
  return rest.length;
}
