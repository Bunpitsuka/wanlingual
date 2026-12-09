// FSD50K（Zenodo 4060432、Freesound 由来の 51,197 クリップ・200 クラス）のメタデータだけ読んで、
// 犬系クラス（Dog / Bark / Bow-wow / Growling / Howl / Whimper_(dog) / Yip …）のクリップを **ライセンスごと**に数える純粋関数（2026-12-03、datasets.md 次の一手 2）。
// 目的は「商用で使える素材（CC0、次いで CC BY）の在庫調べ」。音声（dev 24 GB・eval 5 GB）は落とさない。
// ライセンスはクリップ単位（Freesound の投稿者が選ぶ: CC0 / CC BY / CC BY-NC / Sampling+）で、metadata zip の *clips_info*.json に URL で入っている。
// 本物のファイルの形は確かめていない（この作業環境から Zenodo に届かない）ので、列やキーは名前で探し、見つからなければ Summary に見出しを出して次の夜に直す。
import { playpantUrl } from './playpant.mjs';
import { CAT } from '../../app/js/classify.js'; // 2026-12-09: fsd50kFeatureReport の「ルール判定 1 位」の気持ちの名前

export const FSD50K = {
  record: 4060432,
  url: 'https://zenodo.org/records/4060432',
  /** データセット全体のライセンスは CC BY 4.0（論文・ground truth）。音声はクリップごと（Freesound の投稿者が選ぶ） */
  license: 'クリップ単位（CC0 / CC BY / CC BY-NC / Sampling+）',
  files: { groundTruth: 'FSD50K.ground_truth.zip', metadata: 'FSD50K.metadata.zip' },
};

/** Zenodo の直接ダウンロード URL（Dog play pant と同じ: 既定は API の /content、api:false で記録ページの ?download=1） */
export function fsd50kUrl(name, { api = true } = {}) {
  return playpantUrl(name, { api }).replace(/\/records\/\d+\//, `/records/${FSD50K.record}/`);
}

/**
 * Zenodo の記録 JSON の files → [{ key, size }]（size はバイト、無ければ null。順は記録どおり）。
 * eval 音声 zip（約 5 GB、分割 .z01 + .zip か 1 本か）が Actions のディスクに入るかの見積もり用（2026-12-05、datasets.md 次の一手 2）。読めなければ []。
 */
export function recordFiles(recordJson) {
  let d; try { d = typeof recordJson === 'string' ? JSON.parse(recordJson) : recordJson; } catch { d = null; }
  return (d?.files ?? []).filter(f => typeof f?.key === 'string').map(f => ({ key: f.key, size: Number.isFinite(f.size) ? f.size : null }));
}

/** バイト → 「1.2 GB」「377.4 MB」「123 KB」（null は「?」） */
export function fmtBytes(n) {
  if (n == null) return '?';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
  return Math.round(n / 1e3) + ' KB';
}

/**
 * Zenodo の記録 JSON の files から eval 音声 zip の分割ファイルを zip の順に選ぶ → [{ key, size }]（`.z01`, … , `.zip`。2026-12-06）。
 * 名前に eval と audio が入る `.zNN` / `.zip`。dev（6 分割・約 18 GB）は選ばない。無ければ []。
 */
export function pickEvalAudioParts(recordJson) {
  const files = recordFiles(recordJson).filter(f => /eval/i.test(f.key) && /audio/i.test(f.key) && /\.(z\d+|zip)$/i.test(f.key));
  const num = k => { const m = /\.z(\d+)$/i.exec(k); return m ? Number(m[1]) : Infinity; };
  return files.sort((a, b) => num(a.key) - num(b.key) || a.key.localeCompare(b.key));
}

/** Zenodo の記録 JSON の files から、ground truth と metadata の zip の名前を選ぶ（名前が変わっていても拾う。無ければ既定の名前） */
export function pickFsd50kFiles(recordJson) {
  let d; try { d = typeof recordJson === 'string' ? JSON.parse(recordJson) : recordJson; } catch { d = null; }
  const keys = (d?.files ?? []).map(f => f?.key).filter(k => typeof k === 'string');
  const pick = (re, fallback) => keys.find(k => re.test(k) && !/audio/i.test(k)) ?? fallback;
  return { groundTruth: pick(/ground[_ ]?truth.*\.zip$/i, FSD50K.files.groundTruth), metadata: pick(/metadata.*\.zip$/i, FSD50K.files.metadata), keys };
}

/** CSV（RFC 4180 風。引用符の中の `,` と改行、`""` を扱う）→ 行ごとの配列。空行は飛ばす */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(v => v !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(v => v !== '')) rows.push(row);
  return rows;
}

/** vocabulary.csv（`index,label,mid`、ヘッダ無し）→ [{ index, label, mid }]。ヘッダ行があれば飛ばす */
export function parseVocabulary(text) {
  return parseCsv(text).filter(r => r.length >= 2 && /^\d+$/.test(r[0].trim())).map(r => ({ index: Number(r[0]), label: r[1].trim(), mid: (r[2] ?? '').trim() }));
}

/**
 * dev.csv / eval.csv（`fname,labels,mids[,split]`。labels は `"Bark,Dog,Animal"` のように引用符つきのカンマ区切り）→ { header, rows: [{ fname, labels, split }] }。
 * 列は名前で探す（fname / labels / split）。ヘッダが無ければ 1 列目・2 列目・4 列目。
 */
export function parseGroundTruth(text) {
  const all = parseCsv(text);
  if (!all.length) return { header: [], rows: [] };
  const h = all[0].map(v => v.trim().toLowerCase());
  const hasHeader = h.includes('fname') || h.includes('labels');
  const header = hasHeader ? all[0].map(v => v.trim()) : [];
  const iF = hasHeader ? h.indexOf('fname') : 0, iL = hasHeader ? h.indexOf('labels') : 1, iS = hasHeader ? h.indexOf('split') : 3;
  const rows = [];
  for (const r of hasHeader ? all.slice(1) : all) {
    const fname = (r[iF] ?? '').trim();
    if (!fname) continue;
    const labels = (r[iL] ?? '').split(',').map(v => v.trim()).filter(Boolean);
    const split = iS >= 0 ? (r[iS] ?? '').trim() : '';
    rows.push({ fname, labels, split });
  }
  return { header, rows };
}

/**
 * ライセンス URL（Freesound の表記）→ 区分。CC0 と CC BY が商用可、CC BY-NC・Sampling+ は検証専用、分からなければ 'その他'。
 * 例: http://creativecommons.org/publicdomain/zero/1.0/ → CC0、…/licenses/by/3.0/ → CC BY、…/licenses/by-nc/3.0/ → CC BY-NC、…/licenses/sampling+/1.0/ → Sampling+
 */
export const LICENSE_KINDS = ['CC0', 'CC BY', 'CC BY-NC', 'Sampling+', 'その他'];
export function licenseKind(url) {
  const u = String(url ?? '').toLowerCase();
  if (!u) return 'その他';
  if (/publicdomain\/zero|cc0|creative commons 0/.test(u)) return 'CC0';
  if (/sampling\+|sampling%2b|sampling plus/.test(u)) return 'Sampling+';
  if (/licenses\/by-nc|by-nc|attribution noncommercial/.test(u)) return 'CC BY-NC';
  if (/by-sa|by-nd|sharealike|noderiv/.test(u)) return 'その他'; // Freesound には無いはずだが、出たら商用可に数えない
  if (/licenses\/by\/|\bby\b|^attribution( \d.*)?$/.test(u)) return 'CC BY';
  return 'その他';
}
/** 商用（アフィリエイト・クラファン導線あり）で安全に使える区分 */
export const COMMERCIAL_OK = ['CC0', 'CC BY'];

/** 犬系クラスの名前（FSD50K は AudioSet の名前: Dog / Bark / Bow-wow / Growling / Howl / Whimper_(dog) / Yip。Growling は猫にも付く） */
export const DOG_CLASS_RE = /^(dog|bark|bow-wow|growling|howl|whimper(_\(dog\))?|yip)$/i;
export function dogClasses(vocab) {
  return vocab.map(v => v.label).filter(l => DOG_CLASS_RE.test(l) || /dog/i.test(l));
}

/**
 * *clips_info*.json（{ "<fname>": { title, description, tags, license, uploader } } の形を想定）→ Map<fname, licenseKind>。
 * 形が違えば（配列、キーが id の列 …）できる範囲で拾う。投稿者名・題名は読まない（人の名前になり得る）。
 */
export function clipLicenses(json) {
  let d; try { d = typeof json === 'string' ? JSON.parse(json) : json; } catch { return new Map(); }
  const out = new Map();
  const put = (k, v) => { if (k != null && v && typeof v === 'object') out.set(String(k), licenseKind(v.license ?? v.licence ?? v.License)); };
  if (Array.isArray(d)) for (const v of d) put(v?.fname ?? v?.id ?? v?.name, v);
  else if (d && typeof d === 'object') for (const [k, v] of Object.entries(d)) put(k, v);
  return out;
}

/**
 * 犬系クラスごと・ライセンスごとの件数。
 * sets: [{ name: 'dev'|'eval', rows: parseGroundTruth(...).rows, lic: clipLicenses(...) }]。
 * 戻り値 { classes: [{ label, by: { dev: { CC0, 'CC BY', …, total }, eval: {...}, all: {...} } }], dogUnion: 同じ形（犬系のどれかが付くクリップ。Dog の印が無い Growling だけのクリップ＝猫のうなり等は除く）, dogIds: { CC0: [fname…], 'CC BY': [...] }（犬系、昇順）, licensesSeen: { 区分: 件数 }（全クリップ）, unknown: ライセンスが引けなかった犬系の本数 }
 */
export function countDogClips(vocab, sets) {
  const labels = dogClasses(vocab);
  const blank = () => Object.fromEntries([...LICENSE_KINDS, 'total'].map(k => [k, 0]));
  const sum = (a, b) => { const o = blank(); for (const k of Object.keys(o)) o[k] = (a[k] || 0) + (b[k] || 0); return o; };
  const classes = labels.map(label => ({ label, by: {} }));
  const dogUnion = { by: {} };
  const dogIds = Object.fromEntries(LICENSE_KINDS.map(k => [k, []]));
  const licensesSeen = {};
  let unknown = 0;
  for (const set of sets) {
    for (const c of classes) c.by[set.name] = blank();
    dogUnion.by[set.name] = blank();
    for (const r of set.rows) {
      const kind = set.lic.has(r.fname) ? set.lic.get(r.fname) : null;
      licensesSeen[kind ?? '（不明）'] = (licensesSeen[kind ?? '（不明）'] || 0) + 1;
      const k = kind ?? 'その他';
      const hits = r.labels.filter(l => labels.includes(l));
      if (!hits.length) continue;
      for (const c of classes) if (hits.includes(c.label)) { c.by[set.name][k]++; c.by[set.name].total++; }
      // 「犬系のどれか」: Growling は猫・人にも付くので、Dog の印が無い Growling だけのクリップは数えない（クラスの行には残す）
      const dogHits = hits.filter(l => !/^growling$/i.test(l) || r.labels.some(x => /^dog$/i.test(x)));
      if (!dogHits.length) continue;
      if (kind == null) unknown++;
      dogUnion.by[set.name][k]++; dogUnion.by[set.name].total++;
      dogIds[k].push(r.fname);
    }
  }
  for (const c of classes) c.by.all = Object.values(c.by).reduce(sum, blank());
  dogUnion.by.all = Object.values(dogUnion.by).reduce(sum, blank());
  for (const k of Object.keys(dogIds)) dogIds[k].sort((a, b) => (Number(a) || 0) - (Number(b) || 0) || a.localeCompare(b));
  return { labels, classes, dogUnion, dogIds, licensesSeen, unknown, sets: sets.map(s => ({ name: s.name, n: s.rows.length, withLicense: s.rows.filter(r => s.lic.has(r.fname)).length })) };
}

/** countDogClips の結果 → Markdown の表（Summary 用）。クラス × ライセンス、最後に「犬系のどれか」の行。商用可（CC0 + CC BY）の列つき */
export function fsd50kReport(res, { source = `FSD50K（Zenodo ${FSD50K.record}、ライセンスはクリップ単位）`, maxIds = 20 } = {}) {
  const setNames = res.sets.map(s => s.name);
  let s = `**${source}: 犬系クラスのクリップ数（ライセンスごと。音声は落としていない）**\n`;
  s += `- ground truth: ${res.sets.map(x => `${x.name} ${x.n.toLocaleString()} 本（ライセンスが引けた ${x.withLicense.toLocaleString()}）`).join('、')}。犬系クラス: ${res.labels.length ? res.labels.join('、') : '**見つからない（vocabulary の名前を Summary で確かめる）**'}\n`;
  if (!res.labels.length) return s;
  const cols = [...LICENSE_KINDS, 'total'];
  const head = `| クラス | 集合 | ${LICENSE_KINDS.join(' | ')} | 合計 | **商用可（CC0+CC BY）** |\n|---|---|${cols.map(() => '---:').join('|')}|---:|\n`;
  s += '\n' + head;
  const row = (label, name, b) => `| ${label} | ${name} | ${LICENSE_KINDS.map(k => b[k] || 0).join(' | ')} | ${b.total || 0} | **${COMMERCIAL_OK.reduce((p, k) => p + (b[k] || 0), 0)}** |\n`;
  for (const c of res.classes) {
    for (const n of setNames) s += row(c.label, n, c.by[n]);
    if (setNames.length > 1) s += row(c.label, '合計', c.by.all);
  }
  for (const n of setNames) s += row('**犬系のどれか**', n, res.dogUnion.by[n]);
  if (setNames.length > 1) s += row('**犬系のどれか**', '合計', res.dogUnion.by.all);
  const all = res.dogUnion.by.all;
  const ok = COMMERCIAL_OK.reduce((p, k) => p + (all[k] || 0), 0);
  s += `\n- **犬系のどれかが付くクリップ ${all.total} 本のうち、商用可は ${ok} 本（CC0 ${all.CC0}・CC BY ${all['CC BY']}）**、CC BY-NC ${all['CC BY-NC']}・Sampling+ ${all['Sampling+']}・その他 ${all['その他']}${res.unknown ? `（ライセンスが引けなかった ${res.unknown} 本は その他 に入れた）` : ''}。FSD50K の ground truth は上位クラスにも印が付く（Bark には Dog も付く）ので、クラスの行は重なる。Dog の印が無い Growling だけのクリップ（猫など）は「犬系のどれか」に入れていない\n`;
  s += `- 全クリップのライセンスの内訳: ${Object.entries(res.licensesSeen).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toLocaleString()}`).join('・')}\n`;
  for (const k of COMMERCIAL_OK) {
    const ids = res.dogIds[k];
    if (ids.length) s += `- ${k} の犬系クリップの Freesound ID（先頭 ${Math.min(maxIds, ids.length)} 本／${ids.length}）: ${ids.slice(0, maxIds).join(', ')}\n`;
  }
  s += `- 音声は dev 24 GB（zip 6 分割）・eval 5 GB で Actions には大きすぎ、Freesound の個別ダウンロードはアカウントが要る（社長の判断）。ここでは在庫（件数と ID）だけ\n`;
  return s;
}

/**
 * eval 音声 zip から抜いた CC0 の犬のクリップの表（Summary 用。2026-12-06）。
 * res = { parts: [{ key, size, seconds }]（落とした分割。seconds は取得にかかった秒）, entries: zip の中のファイル数, kinds: [{ kind, dir, stock: 在庫の ID 数（dev+eval）, found: zip にあった数, extracted: 抜けた数, bytes, seconds, wavs: [{ id, seconds, sr, ch, bits }], errors: [文字列] }], extractSeconds }
 */
export function fsd50kAudioReport(res) {
  const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0; };
  let md = `**FSD50K の eval 音声 zip から商用可の犬のクリップだけ抜く（音声は tests/lab/data/ に置くだけで、リポジトリにも製品にも入れない）**\n`;
  if (!res.parts?.length) return md + '- eval 音声 zip が無い（落としていない）\n';
  md += `- 落とした分割: ${res.parts.map(p => `${p.key}（${fmtBytes(p.size)}${p.seconds != null ? `、${Math.round(p.seconds)} 秒` : ''}）`).join('、')}＝合計 ${fmtBytes(res.parts.reduce((s, p) => s + (p.size ?? 0), 0))}。zip の中のファイル ${res.entries.toLocaleString()} 本\n`;
  md += `\n| 区分 | 在庫の ID（dev+eval） | eval の zip にあった | 抜けた | 合計 | 長さの合計 | 1 本の長さ 中央値（最短〜最長） | サンプリング周波数 | 所要秒 |\n|---|---:|---:|---:|---:|---:|---:|---|---:|\n`;
  for (const k of res.kinds) {
    const secs = k.wavs.map(w => w.seconds);
    const srs = Object.entries(k.wavs.reduce((m, w) => { m[w.sr] = (m[w.sr] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).map(([sr, n]) => `${(sr / 1000).toFixed(1)} kHz ${n}`).join('・');
    md += `| ${k.kind} → \`${k.dir}/\` | ${k.stock} | ${k.found} | ${k.extracted} | ${fmtBytes(k.bytes)} | ${secs.length ? (secs.reduce((a, b) => a + b, 0) / 60).toFixed(1) + ' 分' : '—'} | ${secs.length ? `${med(secs).toFixed(1)} 秒（${Math.min(...secs).toFixed(1)}〜${Math.max(...secs).toFixed(1)}）` : '—'} | ${srs || '—'} | ${Math.round(k.seconds)} |\n`;
    for (const e of k.errors.slice(0, 10)) md += `- ${k.kind}: ${e}\n`;
    if (k.errors.length > 10) md += `- ${k.kind}: ほか ${k.errors.length - 10} 件\n`;
  }
  md += `- 抜くのにかかった時間 ${Math.round(res.extractSeconds)} 秒。ID（Freesound）は out/fsd50k-cc0.json。CC BY は投稿者の表示（クレジット）が要るので、既定では抜かない（FSD50K_KINDS に CC BY を足せば \`ccby/\` に抜ける）\n`;
  return md;
}

/**
 * FSD50K の ground truth の印（labels）→ 声の種類の粗い分け（2026-12-08。気持ちのラベルは無いので、Bark／Growling の印だけで分ける）。
 * 吠え+うなり / 吠え / うなり / Dog だけ（Bark も Growling も無い＝くんくん・息・遠吠えなどかもしれない）。印が無ければ '（印なし）'
 */
export function fsd50kKind(labels) {
  if (!Array.isArray(labels)) return '（印なし）';
  const bark = labels.some(l => /^bark$/i.test(l)), growl = labels.some(l => /^growling$/i.test(l));
  return bark && growl ? '吠え+うなり' : bark ? '吠え' : growl ? 'うなり' : 'Dog だけ';
}

/**
 * lab-yamnet が成果物 fsd50k-cc0 から置いた CC0 の犬の WAV の一覧 → Markdown（Summary 用。2026-12-08、datasets.md 次の一手 2）。
 * rows = [{ id, seconds, sr, labels? }]（labels は eval.csv の印。無ければ種類は出さない）。opts.runId は成果物の run（90 日で切れる）。
 * まだ本体の検出器にも YAMNet にも通さない（それは次の歩）。rows が空なら「取れていない」の 1 行。
 */
export function fsd50kCc0Report(rows, { runId = null } = {}) {
  let s = `**FSD50K の CC0 の犬（lab-fsd50k-audio の成果物 fsd50k-cc0${runId ? `、run ${runId}` : ''}。商用可、製品に入れてよい素材）**\n`;
  if (!rows?.length) return s + `- 成果物から WAV が 1 本も取れていない（成果物の 90 日が切れたか、取得に失敗。ワークフローの env FSD50K_CC0_RUN_ID を新しい run に書き換える）\n`;
  const secs = rows.map(r => r.seconds).filter(Number.isFinite);
  const sorted = [...secs].sort((a, b) => a - b);
  const med = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : 0;
  const srs = Object.entries(rows.reduce((m, r) => { const k = r.sr ?? '?'; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).map(([sr, n]) => `${sr === '?' ? '?' : (sr / 1000).toFixed(1) + ' kHz'} ${n}`).join('・');
  s += `- WAV **${rows.length} 本**、長さの合計 **${(secs.reduce((a, b) => a + b, 0) / 60).toFixed(1)} 分**、1 本 中央値 ${med.toFixed(1)} 秒（${sorted.length ? `${sorted[0].toFixed(1)}〜${sorted[sorted.length - 1].toFixed(1)}` : '—'}）、サンプリング周波数 ${srs || '—'}\n`;
  const withLabels = rows.filter(r => Array.isArray(r.labels));
  if (withLabels.length) {
    const kinds = ['吠え', '吠え+うなり', 'うなり', 'Dog だけ'];
    const by = Object.fromEntries(kinds.map(k => [k, []]));
    for (const r of withLabels) by[fsd50kKind(r.labels)].push(r);
    s += `\n| 種類（eval.csv の印） | 本 | 長さの合計 | 1 本の長さ 中央値 |\n|---|---:|---:|---:|\n`;
    for (const k of kinds) {
      const rs = by[k];
      if (!rs.length) { s += `| ${k} | 0 | — | — |\n`; continue; }
      const ss = rs.map(r => r.seconds).filter(Number.isFinite).sort((a, b) => a - b);
      const m = ss.length ? (ss.length % 2 ? ss[(ss.length - 1) / 2] : (ss[ss.length / 2 - 1] + ss[ss.length / 2]) / 2) : 0;
      s += `| ${k} | ${rs.length} | ${(ss.reduce((a, b) => a + b, 0) / 60).toFixed(1)} 分 | ${m.toFixed(1)} 秒 |\n`;
    }
    if (withLabels.length < rows.length) s += `- 印が引けなかった本 ${rows.length - withLabels.length}（eval.csv に無い ID）\n`;
    s += `- 「Dog だけ」は Bark も Growling も付いていない本（くんくん・息・遠吠え・物音混じりかもしれない。聞かないと分からない）。FSD50K の印は 1 本に複数付く\n`;
  } else s += `- 種類（Bark／Growling の印）は ground truth zip（eval.csv）が無いので出していない\n`;
  s += `\n<details><summary>1 本ごと（${rows.length} 本）</summary>\n\n| Freesound ID | 秒 | sr | 印 |\n|---|---:|---:|---|\n${rows.map(r => `| ${r.id} | ${Number.isFinite(r.seconds) ? r.seconds.toFixed(1) : '—'} | ${r.sr ?? '—'} | ${Array.isArray(r.labels) ? r.labels.join('、') || '—' : '—'} |`).join('\n')}\n\n</details>\n`;
  s += `- まだ本体の検出器にも YAMNet にも通していない（次の歩: features-check.mjs・yamnet-check.mjs に ESC-50 とは別の行で）。音声は tests/lab/data/ に置くだけで、リポジトリには入れない\n`;
  return s;
}

/** 種類の並び（fsd50kKind の戻り値。'（印なし）' は eval.csv に無かった本） */
export const FSD50K_KINDS = ['吠え', '吠え+うなり', 'うなり', 'Dog だけ', '（印なし）'];

/**
 * FSD50K の CC0 の犬を本体の検出器に通した結果 → Markdown（2 歩目、2026-12-09。features-check.mjs が呼ぶ）。
 * fsd = features-check.mjs の analyze() の行（{ id, fsdKind, seconds, n, peakDb, clusterDrops: [{ n, lvlDrop, dur, gap, f0, cent, top, topP }] }）。
 * base = ESC-50・CC0 5 本の行（基準の行は ESC-50 の吠え 40 本を同じ塊の手順で）。
 * FSD50K のファイルは 0.3〜30 秒とばらばら（Freesound の投稿）なので、ESC-50 の「5 秒のファイル全体」の数字とは混ぜず、
 * **本体 mic.js と同じ区切りの塊**ごとに掛け直した数字（clusterDrops）で種類ごとに見る。fsd が空なら ''。
 */
export function fsd50kFeatureReport(fsd, base, { midDb = 4 } = {}) {
  if (!fsd?.length) return '';
  const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const f1 = v => v == null ? '—' : v.toFixed(1), fi = v => v == null ? '—' : String(Math.round(v));
  const share = (arr, pred) => arr.length ? `${Math.round(arr.filter(pred).length / arr.length * 100)}%` : '—';
  const label = k => CAT[k]?.label ?? k;
  const clustersOf = list => list.flatMap(r => (r.clusterDrops ?? []).filter(c => c.n > 0));
  const topNote = cl => {
    const det = cl.filter(c => typeof c.top === 'string');
    if (!det.length) return '—';
    const cnt = {}; for (const c of det) cnt[c.top] = (cnt[c.top] || 0) + 1;
    return Object.entries(cnt).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => `${label(k)} ${v}`).join('・');
  };
  const threat = cl => { const det = cl.filter(c => typeof c.top === 'string'); return det.length ? `${det.filter(c => c.top === 'threat').length}/${det.length}` : '—'; };
  const rowOf = (name, list) => {
    const det = list.filter(r => r.n > 0), cl = clustersOf(list), multi = cl.filter(c => c.n >= 2);
    const d = multi.map(c => c.lvlDrop).filter(Number.isFinite), f0s = cl.map(c => c.f0).filter(v => v > 0), peaks = list.map(r => r.peakDb).filter(Number.isFinite);
    const gaps = multi.map(c => c.gap).filter(Number.isFinite);
    return `| ${name} | ${list.length} | ${det.length} | ${cl.length} | ${multi.length} | ${fi(q(cl.map(c => c.n), 0.5))} | ${fi(q(cl.map(c => c.dur * 1000).filter(Number.isFinite), 0.5))} | ${fi(q(gaps.map(g => g * 1000), 0.5))} | ${fi(q(f0s, 0.5))} | ${cl.length ? share(cl, c => !(c.f0 > 0)) : '—'} | ${fi(q(cl.map(c => c.cent).filter(v => v > 0), 0.5))} | ${f1(q(d, 0.5))} | ${share(d, v => v > midDb)} | ${f1(q(peaks, 0.5))} | ${topNote(cl)} | ${threat(cl)} |\n`;
  };
  const kinds = FSD50K_KINDS.filter(k => fsd.some(r => (r.fsdKind ?? '（印なし）') === k));
  const escDogs = base.filter(r => r.source === 'ESC-50' && r.category === 'dog');
  let md = `### FSD50K の CC0 の犬 ${fsd.length} 本を本体の検出器に通した結果（商用可の素材。ESC-50 とは別の行。2026-12-09）\n\n`;
  md += `ファイルは ${f1(Math.min(...fsd.map(r => r.seconds)))}〜${f1(Math.max(...fsd.map(r => r.seconds)))} 秒とばらばら（Freesound の投稿）なので、ファイル全体ではなく **本体 mic.js と同じ区切り（0.7 秒あいたら切る）の塊**ごとに本体と同じ \`analyzeSamples()\` と \`rules()\` を掛け直した数字。種類は eval.csv の Bark／Growling の印（1 本に複数付く。「Dog だけ」は聞かないと分からない）。基準の行は ESC-50 の吠え ${escDogs.length} 本（NC、検証専用）を同じ塊の手順で。lvlDrop・間隔は 2 回以上鳴いた塊だけ。正解ラベルは無いので「ルール判定 1 位」の当たり外れは言えない。\n\n`;
  md += `| 種類 | 本 | 声を拾えた本 | 塊 | 2 回以上の塊 | 1 塊の回数 | 1 回の長さ ms | 間隔 ms | f0 Hz | f0 取れず | cent Hz | lvlDrop 中央値 dB | >${midDb} dB | ピーク dBFS | ルール判定 1 位（塊） | 威嚇 が 1 位の塊 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
  for (const k of kinds) md += rowOf(`dog(fsd:cc0) ${k}`, fsd.filter(r => (r.fsdKind ?? '（印なし）') === k));
  md += rowOf('**全部**', fsd);
  if (escDogs.length) md += rowOf('基準: ESC-50 吠え（NC）', escDogs);
  const missed = fsd.filter(r => r.n === 0);
  // 2026-12-09 の run: 拾えなかった 11 本のうち 8 本はピークが −27〜−4 dBFS と大きかった。本体 features.js の しきい値 = max(静かな 20% 点 × 4, ピーク × 0.18, 0.004) なので、
  // ピークが十分でも 0 回になるのは (a) 静かな区間が無く 20% 点 × 4 がピークを超えた（しきい値 ≥ ピーク）か (b) 越えた区間が全部 45 ms 未満。rows[].thr / peak（RMS）で分ける
  const absDb = Math.round(20 * Math.log10(0.004));
  const dbOf = v => Number.isFinite(v) && v > 0 ? 20 * Math.log10(v) : null;
  const whyMissed = r => !Number.isFinite(r.peakDb) ? '不明' : r.peakDb <= absDb ? `${absDb} dBFS 以下（小さい）` : Number.isFinite(r.thr) && Number.isFinite(r.peak) && r.thr >= r.peak ? 'しきい値 ≥ ピーク（静かな区間が無い）' : '45 ms 未満';
  md += `\n- 読み方: (1) 「吠え」の行の f0・長さ・間隔・ルール判定の内訳が ESC-50 の基準の行と同じ帯なら、製品に入れてよい素材でも 11-03 以来の見立て（吠えは 警戒／遊ぼう／うれしい に散り、さみしい・威嚇 はほぼ出ない）が成り立つ。(2) 「うなり」「吠え+うなり」の行で f0 が 100〜200 Hz に寄り 威嚇 が増えていれば、12-05 のピッチ直し（wl-v17）が商用可の素材でも効いている（Dog play pant 12-07: うなり 1 回だけの塊は 威嚇、2 回以上は 警戒）。(3) 「Dog だけ」23 本は中身が分からないので、f0 取れず・lvlDrop が大きい本は くんくん・息の候補。\n`;
  md += `- 声を拾えなかった本 ${missed.length}${missed.length ? `（${missed.map(r => `${r.id} ${r.fsdKind ?? ''} ピーク ${f1(r.peakDb)}／しきい値 ${f1(dbOf(r.thr))} dBFS＝${whyMissed(r)}`).join('、')}）` : ''}。本体の検出器は フレーム RMS > しきい値（max(静かな 20% 点 × 4, ピーク × 0.18, 0.004 ≒ −48 dBFS)）の区間を声にし、45 ms 未満は捨てる。ピークが大きいのに 0 回なら、静かな区間が無くて しきい値 がピークを超えた（ずっと鳴いている・うるさい録音）か、越えた区間が 45 ms 未満。\n`;
  // 回数（全体）> 0 なのに塊で掛け直すと 0 になる本（塊の中に静かな区間が無いと、塊の中の 20% 点 × 4 がピークを超える疑い。本体 mic.js も塊に analyzeSamples() を掛けるので同じことが起こり得る）
  const lostInCluster = fsd.filter(r => r.n > 0 && !(r.clusterDrops ?? []).some(c => c.n > 0));
  if (lostInCluster.length) md += `- ファイル全体では拾えたのに、塊で掛け直すと 0 回になった本 ${lostInCluster.length}（${lostInCluster.map(r => `${r.id} ${r.fsdKind ?? ''} 回数 ${r.n}・塊 ${(r.clusterDrops ?? []).length}`).join('、')}）。本体 mic.js も塊に \`analyzeSamples()\` を掛けるので、塊の中に静かな区間が無い（声が塊いっぱいに続く）と同じことが起こり得る。\n`;
  const perFile = fsd.map(r => { const cl = (r.clusterDrops ?? []).filter(c => c.n > 0); return `| ${r.id} | ${r.fsdKind ?? '—'} | ${(r.seconds ?? 0).toFixed(1)} | ${r.n} | ${cl.length} | ${fi(q(cl.map(c => c.f0).filter(v => v > 0), 0.5))} | ${fi(q(cl.map(c => c.dur * 1000), 0.5))} | ${fi(q(cl.map(c => c.cent).filter(v => v > 0), 0.5))} | ${f1(q(cl.filter(c => c.n >= 2).map(c => c.lvlDrop).filter(Number.isFinite), 0.5))} | ${Number.isFinite(r.peakDb) ? f1(r.peakDb) : '—'} | ${f1(dbOf(r.thr))} | ${r.n === 0 ? whyMissed(r) : ''} | ${topNote(cl)} |`; }).join('\n');
  md += `\n<details><summary>1 本ごと（${fsd.length} 本。f0・長さ・cent・lvlDrop は塊の中央値）</summary>\n\n| Freesound ID | 種類 | 秒 | 回数（全体） | 塊 | f0 | 長さ ms | cent | lvlDrop | ピーク dBFS | しきい値 dBFS | 拾えなかった理由 | ルール判定 1 位（塊） |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|\n${perFile}\n\n</details>\n`;
  md += `- YAMNet の犬らしさ（しきい値 0.3 で何本残るか）は yamnet-check.mjs の「FSD50K の CC0 の犬を YAMNet に通した結果」の表（2026-12-10、1 本 2 塊まで＋塊なしはピーク周り）。音声は tests/lab/data/ に置くだけで、リポジトリには入れない\n`;
  return md + '\n';
}

/**
 * フレーム RMS がいちばん大きい時刻（秒）。本体 features.js と同じ frame 1024 / hop 256（2026-12-10）。
 * 本体の検出器が 1 回も拾えなかった本（しきい値 ≥ ピーク・45 ms 未満・小さい）でも YAMNet には「いちばん大きいところの 2 秒」を通すために使う。
 * 声の無い（全部 0）ときは 0。
 */
export function peakTimeOf(x, sr, { frame = 1024, hop = 256 } = {}) {
  const n = x.length, frames = Math.max(1, Math.floor((n - frame) / hop));
  let best = 0, peak = -1;
  for (let f = 0; f < frames; f++) {
    let s = 0; const o = f * hop;
    for (let i = 0; i < frame; i++) { const v = x[o + i] || 0; s += v * v; }
    if (s > peak) { peak = s; best = f; }
  }
  return (best * hop + frame / 2) / sr;
}

/**
 * FSD50K の 1 本から YAMNet に通す区間を選ぶ（3 歩目、2026-12-10。純粋関数）。
 * clusters = clustersFromEvents(events, totalSec, { minSec })（本体 dogcheck.js と同じ「前を足して最低 minSec 秒の実音」）。
 * 1 本の塊は maxClusters まで（先頭から。0 = 全部）: 86 本の塊は 213 個で、全部通すと lab-yamnet の 30 分の枠が苦しいので既定 2（110 個 + 塊なし 20 本 ≒ 130 回）。
 * 塊が 1 つも無い本（検出器が拾えなかった・塊で掛け直すと 0 回）は、ピーク（peakSec）の少し後ろで終わる minSec 秒＝「ピーク周り」を 1 つ通す（how: 'ピーク周り'）。
 * 戻り値: [{ start, end, n, how: '塊' | 'ピーク周り' }]
 */
export function pickFsd50kSegments(clusters, totalSec, { minSec = 2, maxClusters = 2, peakSec = 0, tail = 0.12 } = {}) {
  const cl = (clusters ?? []).filter(c => c.end > c.start);
  if (cl.length) return (maxClusters > 0 ? cl.slice(0, maxClusters) : cl).map(c => ({ start: c.start, end: c.end, n: c.n, how: '塊' }));
  if (!(totalSec > 0)) return [];
  let end = Math.min(totalSec, (Number.isFinite(peakSec) ? peakSec : 0) + tail);
  let start = Math.max(0, end - minSec);
  if (end - start < minSec) end = Math.min(totalSec, start + minSec);
  return [{ start, end, n: 0, how: 'ピーク周り' }];
}

/**
 * FSD50K の CC0 の犬を YAMNet に通した結果 → Markdown（3 歩目、2026-12-10。yamnet-check.mjs が呼ぶ）。
 * rows = [{ id, fsdKind, seconds, segs: [{ start, end, n, how, seconds, dog, dogSum, top: [名前…], ms }] }]（segs は pickFsd50kSegments の区間ごとの結果）。
 * 種類ごとに: 本・通した区間（塊／ピーク周り）・「犬」（犬らしさ ≥ threshold）の区間・1 区間でも「犬」の本・犬らしさ中央値・上位クラスの最頻・ms 中央値。
 * ESC-50・CC0・Dog play pant の表（thresholdReport・playpantYamnetReport）とは別の行なので、従来の数字は変わらない。rows が空なら ''。
 */
export function fsd50kYamnetReport(rows, { threshold = 0.3, minSec = 2, maxClusters = 2 } = {}) {
  if (!rows?.length) return '';
  const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const pc = v => v == null ? '—' : `${Math.round(v * 100)}%`;
  const frac = (a, b) => b ? `${a}/${b}（${Math.round(a / b * 100)}%）` : '—';
  const segsOf = list => list.flatMap(r => (r.segs ?? []).filter(s => s.dog != null));
  const mode = segs => { const c = {}; for (const s of segs) { const k = s.top?.[0]; if (k) c[k] = (c[k] || 0) + 1; } const e = Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); return e.length ? e.slice(0, 2).map(([k, v]) => `${k} ${v}`).join('・') : '—'; };
  const rowOf = (name, list) => {
    const segs = segsOf(list), cl = segs.filter(s => s.how === '塊'), pk = segs.filter(s => s.how !== '塊');
    const dogSegs = segs.filter(s => s.dog >= threshold);
    const files = list.filter(r => (r.segs ?? []).some(s => s.dog != null)), dogFiles = files.filter(r => r.segs.some(s => s.dog >= threshold));
    const ms = segs.map(s => s.ms).filter(Number.isFinite);
    return `| ${name} | ${list.length} | ${cl.length}＋${pk.length} | ${frac(dogSegs.length, segs.length)} | ${frac(cl.filter(s => s.dog >= threshold).length, cl.length)} | ${frac(pk.filter(s => s.dog >= threshold).length, pk.length)} | ${frac(dogFiles.length, files.length)} | ${pc(q(segs.map(s => s.dog), 0.5))} | ${mode(segs)} | ${ms.length ? Math.round(q(ms, 0.5)) : '—'} |\n`;
  };
  const kinds = FSD50K_KINDS.filter(k => rows.some(r => (r.fsdKind ?? '（印なし）') === k));
  const all = segsOf(rows);
  let md = `### FSD50K の CC0 の犬 ${rows.length} 本を YAMNet に通した結果（商用可の素材。ESC-50・Dog play pant とは別の行。2026-12-10）\n\n`;
  md += `本体 dogcheck.js と同じ「前を足して最低 ${minSec} 秒の実音」の塊（本体 mic.js の区切り）を 1 本 ${maxClusters > 0 ? `${maxClusters} 塊まで` : '全部'}通した（塊は features-check と同じ \`clustersFromEvents\`）。本体の検出器が 1 塊も拾えなかった本は「ピーク周り」（いちばん大きいところで終わる ${minSec} 秒）を 1 つ通した。「犬」= 犬らしさ（犬系クラスの最大値）≥ ${threshold}。種類は eval.csv の Bark／Growling の印。正解ラベルは無い。\n\n`;
  md += `| 種類 | 本 | 通した区間（塊＋ピーク周り） | 「犬」（全区間） | 「犬」（塊） | 「犬」（ピーク周り） | 1 区間でも「犬」の本 | 犬らしさ中央値 | 上位クラスの最頻 | ms 中央値 |\n|---|---|---|---|---|---|---|---|---|---|\n`;
  for (const k of kinds) md += rowOf(`dog(fsd:cc0) ${k}`, rows.filter(r => (r.fsdKind ?? '（印なし）') === k));
  md += rowOf('**全部**', rows);
  const dogAll = all.filter(s => s.dog >= threshold);
  md += `\n- 読み方: (1) 「吠え」「吠え+うなり」の塊が ${threshold} でほぼ残れば（Dog play pant の吠え 13/13・ESC-50 の塊 94%）、商用可の素材でも本体の犬の声チェックは吠えを落とさない。(2) 「うなり」「Dog だけ」で落ちる本は、くんくん・息と同じく YAMNet が苦手な声の候補（落ちても「教えたら保存」で拾える、plan #14 設計メモ 3）。(3) 「ピーク周り」は検出器が拾えなかった本＝YAMNet が「犬」と言うのに本体が 0 回なら、検出のしきい値の側の弱点（accuracy.md 12-09 の既知の弱点）の裏づけ。今回: 全区間 ${all.length} のうち「犬」${dogAll.length}（${all.length ? Math.round(dogAll.length / all.length * 100) : 0}%）。\n`;
  md += `- 注意: Freesound の投稿（録音条件はばらばら、正規化なし）。上位クラスが Dog でなく Animal／Domestic animals, pets になる塊も犬系の最大値で数える（dogScore は犬系クラスの最大）。\n`;
  const perFile = rows.map(r => `| ${r.id} | ${r.fsdKind ?? '—'} | ${(r.seconds ?? 0).toFixed(1)} | ${(r.segs ?? []).length ? r.segs.map(s => `${s.how === '塊' ? '塊' : 'ピ'} ${(s.start ?? 0).toFixed(1)}–${(s.end ?? 0).toFixed(1)}s ${pc(s.dog)}`).join('／') : '—'} | ${(r.segs ?? []).map(s => s.top?.[0]).filter(Boolean).join('／') || '—'} |`).join('\n');
  md += `\n<details><summary>1 本ごと（${rows.length} 本。区間ごとの犬らしさ。塊＝塊、ピ＝ピーク周り）</summary>\n\n| Freesound ID | 種類 | 秒 | 区間と犬らしさ | 上位クラス |\n|---|---|---|---|---|\n${perFile}\n\n</details>\n`;
  md += `- 音声は tests/lab/data/ に置くだけで、リポジトリには入れない。生データは out/fsd50k-yamnet.json\n`;
  return md + '\n';
}
