// collect.js — 「判定の改善に協力する（任意）」で送る 1 件を作る・検査する純粋関数（docs/backend-design.md 2・4 節）。
// 送るのは、飼い主が正解をタップした瞬間の「特徴量 8 つ・正解・判定・6 つの %」など数字と短い文字列だけ。
// 音声・波形・名前・連絡先が入る余地が無いように、キーの一覧（PAYLOAD_KEYS / FEAT_KEYS）を固定し、それ以外は捨てる・はねる。
// サーバー側（Worker）も同じ validate() を使う予定なので、このファイルは他のモジュールに依存しない。
//
// 2026-12-18 時点: まだ app.js からは呼ばれていない（設計の順番 1）。送信先 URL が app/collect.json に無い間は、
// 設定のトグルも送信も公開ページには現れない（collectUrl() が null）。初回稼働は社長が URL を入れたとき。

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
