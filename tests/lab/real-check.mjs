// real-check.mjs — 正解ラベル付きの本物の犬で、`docs/accuracy.md` 冒頭「正解ラベルが来たら、何を順に測るか」の表を出す（2026-12-28。純粋関数、tests/lab だけ。本体は触っていない）
//
// 入力は 2 通り（どちらも `tests/real/`、gitignore）:
//   1. アプリの「学習データをコピー」の JSON（`store.js` の exportJSON: { app, v, dog, samples:[{ t, label, pred, f: 特徴量 8 つ, src }] }）。
//      音声は入っていない。社長がボタンでコピーして `tests/real/<名前>.json` に置く。
//   2. 録音ファイル＋気持ち（2026-12-29 に足した）: `tests/real/<気持ち>/<名前>.wav|m4a|mp3`。フォルダ名が正解（警戒・威嚇・要求・遊ぼう・さみしい・うれしい、
//      または alarm・threat・demand・play・lonely・excited）。1 本ずつ本体と同じ analyzeSamples(x, sr) に通し（録音ファイルの道＝app.js runFile と同じで
//      thrAbs 既定・2 段目は掛けない）、JSON と同じ形の件 { label, pred: null, f, src: 'file' } にする。pred は無い（アプリがそのとき出した判定は JSON にしか無い）
//      ので (a′) には入らない。0 回の本は件にせず「0 回」の表に出す（アプリなら noBarkHint の一言が出て判定なし、と同じ）。
//      sr は元のまま読む（アプリは端末の AudioContext の sr に変換されるので 44.1 ↔ 48 kHz の差があり得る。それは順 5（オクターブ）の件で見る）。
//      wav 以外は先に Chromium で隣に .wav を置いてから読む（decode.mjs。m4a は mp4a エントリから元の sr を読む）。
//
//   node tests/lab/real-check.mjs [file.json | dir | <気持ち>/x.wav ...]     既定: tests/real/*.json と tests/real/<気持ち>/*。無ければその旨を出して 0 で終わる
//
// 出す表（accuracy.md の表の順）:
//   順 0 (a) ルールのみ rules(f) の 1 位 ＝ label の割合 / (a′) アプリがそのとき出した判定 pred ＝ label（飼い主が見た数字。kNN 込み）
//        (b) kNN あり: 1 件ずつ抜いて残りを samples にした predict(f, 残り)（leave-one-out。本体と同じ n/(n+8) ブレンド）
//        (c) 気持ち別の 6×6 の表（正解 × 判定。何が何に化けるか） (d) src（mic／file）別
//   順 1 遠吠え: howl > 0 の件（1 声 0.8 秒超・f0 あり）の いま／直し案 C の 1 位 と label、C で 1 位が変わる件数（副作用）
//   順 2 うなり: 威嚇 の件の f0・n と いま の 1 位（f0 < 200 Hz・n ≥ 2 で 警戒 に出ていれば 12-07 の弱点そのもの）。(b) 録音の件だけ「ざらつき」acPeak（2026-12-31。growl.mjs toneOfEvents、JSON の件には無い）
//   順 3 さみしい: label 別の lvlDrop（中央値・25–75%・3 dB 超の割合）。(b) 録音の件だけ MFCC c3（16 kHz、2026-12-30。lab-yamnet の features-check と同じ出し方。JSON の件には無い）
//   順 4 要求: label 別の gapCv・gap・dur
// 件数の目安: 10 件で「仮」、20 件で accuracy.md の「記録」の表に書く。20 件に満たないうちは 1 件で決めてよいのは順 1（C）だけ。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATS, CAT, rules, predict, top, noBarkHint, NO_BARK_CONTINUOUS } from '../../app/js/classify.js';
import { analyzeSamples } from '../../app/js/features.js';
import { importJSON } from '../../app/js/store.js';
import { howlTerm, rulesVariant, VARIANTS } from './howlrule.mjs';
import { readWav } from './wav.mjs';
import { resampleTo16k, YAMNET_SR } from '../../app/lab/yamnet.js';
import { mfccOfEvents } from '../../tools/mfcc-bench.mjs';
import { toneOfEvents } from './growl.mjs';

/** 録音の MFCC c3 の出し方（2026-12-30。順 3 の (b)）: lab-yamnet の features-check.mjs と同じ＝16 kHz に落としてから frame 512 / hop 128、声 1 回ごとのフレームだけの平均。
 *  基準（accuracy.md 2026-11-20）: ESC-50 の吠え 40 本 c3 −6.1±2.3、CC0 くんくん 0.2（+2.8σ）、うなり −3.1（+1.3σ）。本体には入れていない（plan #13） */
export const MFCC = { sr: YAMNET_SR, frame: 512, hop: 128, coef: 3 };
export const C3_BASE = { mean: -6.1, sd: 2.3 };
/** 読んだ音（元の sr）＋本体の events → 声のフレームだけの c3（16 kHz）。声のフレームが 1 つも無ければ null */
export function c3Of(x, sr, events) {
  const m = mfccOfEvents(resampleTo16k(x, sr), MFCC.sr, events, { frame: MFCC.frame, hop: MFCC.hop });
  return m.frames ? +m.mean[MFCC.coef].toFixed(2) : null;
}

/** 録音の「ざらつき」acPeak の出し方（2026-12-31。順 2 の (b)）: lab-yamnet の growl.mjs `toneOfEvents` と同じ＝本体と同じ窓（声 1 回の中の picks 最大 6 か所）で
 *  pitchStrict() の候補の中の最大の正規化自己相関（0〜1）。声ごとの中央値 → 件は声の中央値。周期がはっきりした吠えは高く、ざらついた うなり は低い。
 *  基準（accuracy.md 2026-12-04 の run）: ESC-50 の吠え 40 本 0.75（25–75% 0.59–0.86、< 0.5 が 14%）、Dog play pant の うなり 0.43（< 0.5 が 61%）、息 0.39・人の声 0.42（うなり と同じ帯）。
 *  本体には入れていない（威嚇 の `rough` 候補、plan #13b 設計メモ 8）。録音が 5 件以上そろってから見る */
export const AC_BASE = { bark: { med: 0.75, q1: 0.59, q3: 0.86 }, growl: 0.43, thr: 0.5 };
/** 読んだ音（元の sr）＋本体の analyzeSamples() の戻り値 → 件の acPeak（声ごとの中央値）。声が 1 回も無ければ null */
export function acPeakOf(x, sr, a) {
  if (!a.events.length) return null;
  return toneOfEvents(x, sr, a).acPeak;
}

export const FEAT_KEYS = ['n', 'dur', 'gap', 'f0', 'cent', 'gapCv', 'durCv'];   // lvlDrop は 2026-11-15 より前の件には無い（無ければ 0 で読む＝本体と同じ）
export const MIN_TENTATIVE = 10, MIN_RECORD = 20;
export const L = k => CAT[k]?.label ?? k;

/** JSON の文字列 → ラベル付きの件 [{ label, pred, f, src, t, name }]。本体 importJSON の検査に加えて、label が 6 つのどれかで特徴量 7 つが数であることを見る */
export function loadLabeled(text, { name = '' } = {}) {
  return importJSON(text)
    .filter(s => CAT[s.label] && FEAT_KEYS.every(k => Number.isFinite(s.f[k])))
    .map(s => ({ label: s.label, pred: CAT[s.pred] ? s.pred : null, f: s.f, src: s.src === 'file' ? 'file' : 'mic', t: s.t ?? null, name }));
}

// ---- 録音ファイルの口（2026-12-29） ----
/** フォルダ名 → label のキー。日本語の気持ち（UI の表記）と英語のキーの両方を受ける。それ以外は null */
export const LABEL_DIRS = Object.fromEntries(CATS.flatMap(c => [[c.label, c.k], [c.k, c.k]]));
export const labelOfDir = name => LABEL_DIRS[String(name).trim()] ?? null;
export const AUDIO_EXT = /\.(wav|m4a|mp3|mp4|aac|ogg|webm|flac|3gp)$/i;

/** dir（tests/real）の直下の <気持ち>/ フォルダから録音を列挙 → [{ path, label, name, wav }]。wav = 隣にある同名 .wav（無ければ null＝未変換）。気持ちでないフォルダは飛ばす */
export function listRecordings(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const label = labelOfDir(d.name);
    if (!label) continue;
    for (const f of fs.readdirSync(path.join(dir, d.name)).filter(f => AUDIO_EXT.test(f) && !f.startsWith('.')).sort()) out.push(recordingEntry(path.join(dir, d.name, f), label));
  }
  // 「x.m4a」と「x.wav（変換後）」の両方がある → 1 本として数える（m4a の行を残し、wav はその行が指す）
  const byStem = new Map();
  for (const r of out) { const stem = r.path.replace(/\.[^.]+$/, ''); const prev = byStem.get(stem); if (!prev || /\.wav$/i.test(prev.path)) byStem.set(stem, r); }
  return [...byStem.values()];
}
/** 1 本のパス＋label → 列挙の 1 行。name は「<気持ち>/<ファイル名>」（犬の名前がファイル名にあればそのまま出る。表にはこれ以外出さない） */
export function recordingEntry(p, label) {
  return { path: p, label, name: `${path.basename(path.dirname(p))}/${path.basename(p)}`, wav: /\.wav$/i.test(p) ? p : (fs.existsSync(p.replace(/\.[^.]+$/, '.wav')) ? p.replace(/\.[^.]+$/, '.wav') : null) };
}

/**
 * 読んだ WAV（{ x, sr }）＋ label → 件。本体 app.js の runFile と同じく analyzeSamples(x, sr)（thrAbs 既定、2 段目なし）。
 * 1 回以上なら { label, pred: null, f, src: 'file', t: null, name, sr, seconds, c3, acPeak }、0 回なら { zero: true, label, name, sr, seconds, hint: 'continuous' | 'quiet', peakDb }
 * c3・acPeak は f の外に置く（f は本体の feats そのまま＝JSON の件と同じ 8 つ。c3 は順 3 (b)、acPeak は順 2 (b) の材料で、録音にしか無い）
 */
export function sampleFromAudio({ x, sr }, label, name = '') {
  const a = analyzeSamples(x, sr);
  const seconds = +(x.length / sr).toFixed(2);
  if (!a.feats.n) return { zero: true, label, name, sr, seconds, hint: noBarkHint(a) === NO_BARK_CONTINUOUS ? 'continuous' : 'quiet', peakDb: a.peak > 0 ? +(20 * Math.log10(a.peak)).toFixed(1) : -120 };
  return { label, pred: null, f: a.feats, src: 'file', t: null, name, sr, seconds, c3: c3Of(x, sr, a.events), acPeak: acPeakOf(x, sr, a) };
}

/** 列挙 → 読める本（.wav があるもの）を件にする。戻り値 { samples（1 回以上）, zeros（0 回）, pending（.wav がまだ無い＝未変換）, broken（読めなかった） } */
export function loadRecordings(entries) {
  const samples = [], zeros = [], pending = [], broken = [];
  for (const e of entries) {
    if (!e.wav) { pending.push(e); continue; }
    try {
      const s = sampleFromAudio(readWav(e.wav), e.label, e.name);
      (s.zero ? zeros : samples).push(s);
    } catch (err) { broken.push({ ...e, error: String(err?.message || err) }); }
  }
  return { samples, zeros, pending, broken };
}

/** wav 以外（m4a・mp3）を Chromium で隣に .wav として置く（decode.mjs）。Chromium が無ければ何もせず pending のまま */
export async function convertRecordings(entries, { log = console.warn } = {}) {
  const todo = entries.filter(e => !e.wav).map(e => e.path);
  if (!todo.length) return [];
  const { toWavWithChromium } = await import('./decode.mjs');
  try { return await toWavWithChromium(todo, { log }); }
  catch (err) { log(`Chromium で変換できない（PLAYWRIGHT_CHROMIUM_EXECUTABLE か npx playwright install chromium）: ${err?.message || err}`); return []; }
}

const f1r = v => Number.isFinite(v) ? v.toFixed(1) : '—';
/** c3 の z（吠えの基準から何 σ か）。c3 が無ければ null */
export const c3z = c3 => Number.isFinite(c3) ? (c3 - C3_BASE.mean) / C3_BASE.sd : null;
const c3Cell = c3 => Number.isFinite(c3) ? `${c3.toFixed(1)}（${c3z(c3) >= 0 ? '+' : '−'}${Math.abs(c3z(c3)).toFixed(1)}σ）` : '—';
const acCell = v => Number.isFinite(v) ? v.toFixed(2) : '—';
/** 録音ファイルの表（1 本 1 行: 気持ち・sr・長さ・回数・1 声・f0・lvlDrop・c3・acPeak・ルールの 1 位）と 0 回・未変換・読めない本 */
export function recordingsReport({ samples = [], zeros = [], pending = [], broken = [] }) {
  const all = samples.length + zeros.length + pending.length + broken.length;
  if (!all) return '';
  let md = `#### 録音ファイル（\`tests/real/<気持ち>/\`、${all} 本。本体と同じ \`analyzeSamples()\`、2 段目なし、sr は元のまま）\n\n`;
  if (samples.length) {
    md += `| ファイル | 正解 | sr | 長さ | 回数 | 1 声 ms | 間隔 ms | f0 Hz | lvlDrop | c3（16k） | acPeak | ルールの 1 位 |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n`;
    for (const s of samples) {
      const k = top(rules(s.f)).k;
      md += `| ${s.name} | ${L(s.label)} | ${s.sr} | ${s.seconds} 秒 | ${s.f.n} | ${(s.f.dur * 1000).toFixed(0)} | ${s.f.n >= 2 ? (s.f.gap * 1000).toFixed(0) : '—'} | ${s.f.f0 > 0 ? s.f.f0.toFixed(0) : '—'} | ${f1r(s.f.lvlDrop)} | ${c3Cell(s.c3)} | ${acCell(s.acPeak)} | ${L(k)}${k === s.label ? ' ✓' : ''} |\n`;
    }
    md += `\nc3 は MFCC の 3 番目の係数（16 kHz に落としてから、声のフレームだけの平均。\`lab-yamnet\` の表と同じ出し方）。括弧は 吠え の基準 ${C3_BASE.mean}±${C3_BASE.sd}（ESC-50 40 本）からの z。くんくん は +2.8σ、うなり は +1.3σ だった（accuracy.md 11-20）。\n`;
    md += `acPeak は「ざらつき」（本体と同じ窓での自己相関の最大、0〜1。声ごとの中央値。\`growl.mjs\` と同じ出し方）。吠え は ${AC_BASE.bark.med.toFixed(2)}（${AC_BASE.bark.q1.toFixed(2)}–${AC_BASE.bark.q3.toFixed(2)}）、うなり は ${AC_BASE.growl.toFixed(2)} だった（accuracy.md 12-04）。合成の fixtures は 0.98 前後と本物より高い。\n\n`;
  }
  if (zeros.length) md += `0 回（件にしない。アプリなら判定が出ず一言だけ）: ${zeros.map(z => `${z.name}（${L(z.label)}、${z.seconds} 秒、ピーク ${z.peakDb} dBFS、${z.hint === 'continuous' ? '音は大きいのに切れ目なし＝鳴きっぱなし・遠吠え' : '小さい'}）`).join('、')}。鳴きっぱなしが多ければ、録音ファイルにも 2 段目を掛けるか（設計メモ 9 (f) の残り (a)）を順 1 と合わせて考える。\n\n`;
  if (pending.length) md += `未変換（.wav がまだ無い。\`node tests/lab/real-check.mjs\` を Chromium のある環境で打つと隣に .wav を置く）: ${pending.map(p => p.name).join('、')}\n\n`;
  if (broken.length) md += `読めなかった: ${broken.map(b => `${b.name}（${b.error}）`).join('、')}\n\n`;
  return md;
}

export function quantile(arr, p) {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x, y) => x - y), i = (a.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}

/** (a) ルールのみ: 1 件ごとの { label, pred } と的中数 */
export function ruleOnly(samples) {
  const rows = samples.map(s => ({ label: s.label, pred: top(rules(s.f)).k, src: s.src }));
  return summarize(rows);
}

/** (a′) アプリがそのとき出した判定（pred が入っている件だけ） */
export function appPred(samples) {
  return summarize(samples.filter(s => s.pred).map(s => ({ label: s.label, pred: s.pred, src: s.src })));
}

/** (b) kNN あり、leave-one-out: 1 件ずつ抜き、残りを飼い主サンプルとして本体 predict() に通す（残りが 3 件未満なら本体と同じくルールのみ） */
export function leaveOneOut(samples) {
  const rows = samples.map((s, i) => {
    const rest = samples.filter((_, j) => j !== i).map(r => ({ label: r.label, f: r.f }));
    return { label: s.label, pred: top(predict(s.f, rest)).k, src: s.src };
  });
  return summarize(rows);
}

export function summarize(rows) {
  const hits = rows.filter(r => r.pred === r.label).length;
  return { rows, n: rows.length, hits, rate: rows.length ? hits / rows.length : NaN };
}

/** (c) 正解 × 判定の 6×6（CATS の順）。m[label][pred] = 件数 */
export function confusion(rows) {
  const m = {};
  for (const a of CATS) { m[a.k] = {}; for (const b of CATS) m[a.k][b.k] = 0; }
  for (const r of rows) if (m[r.label] && r.pred in m[r.label]) m[r.label][r.pred]++;
  return m;
}

/** (d) src 別の的中 */
export function bySrc(rows) {
  const out = {};
  for (const r of rows) { const o = (out[r.src] ||= { n: 0, hits: 0 }); o.n++; if (r.pred === r.label) o.hits++; }
  return out;
}

/** label 別の特徴量 1 つの分布 { [label]: { n, med, q1, q3, over } }。over は thr を超える割合（thr があるとき） */
export function featureByLabel(samples, key, { thr = null, fallback = 0 } = {}) {
  const out = {};
  for (const c of CATS) {
    const v = samples.filter(s => s.label === c.k).map(s => Number.isFinite(s.f[key]) ? s.f[key] : fallback);
    if (!v.length) continue;
    out[c.k] = { n: v.length, med: quantile(v, 0.5), q1: quantile(v, 0.25), q3: quantile(v, 0.75), over: thr == null ? null : v.filter(x => x > thr).length / v.length };
  }
  return out;
}

/** 順 1: 長い 1 声（howl > 0）の件と、直し案 C で 1 位が変わる件 */
export function howlCheck(samples) {
  const rows = samples.map(s => {
    const base = top(rules(s.f)).k, C = top(rulesVariant(s.f, VARIANTS.C)).k;
    return { label: s.label, howl: howlTerm(s.f), dur: s.f.dur, f0: s.f.f0, base, C, changed: base !== C };
  });
  const long = rows.filter(r => r.howl > 0), changed = rows.filter(r => r.changed);
  return { rows, long, changed, longHitsNow: long.filter(r => r.base === r.label).length, longHitsC: long.filter(r => r.C === r.label).length, sideEffects: changed.filter(r => r.howl === 0).length };
}

/** 順 2: 威嚇 の件の f0・n と いま の 1 位。low = f0 < lowHz で n ≥ 2（12-07 の「2 回以上の うなり は 警戒 に負ける」の形） */
export function growlCheck(samples, { lowHz = 200 } = {}) {
  const rows = samples.filter(s => s.label === 'threat').map(s => ({ f0: s.f.f0, n: s.f.n, base: top(rules(s.f)).k }));
  const low = rows.filter(r => r.f0 > 0 && r.f0 < lowHz && r.n >= 2);
  return { rows, hits: rows.filter(r => r.base === 'threat').length, low, lowToAlarm: low.filter(r => r.base === 'alarm').length };
}

/** 順 2 (b): 録音の件（acPeak があるもの）だけの label 別の acPeak { n, byLabel: { [label]: { n, med, q1, q3, under } } }。under は thr 未満（ざらついた声）の割合 */
export function acPeakByLabel(samples, { thr = AC_BASE.thr } = {}) {
  const withAc = samples.filter(s => Number.isFinite(s.acPeak));
  const byLabel = featureByLabel(withAc.map(s => ({ label: s.label, f: { acPeak: s.acPeak } })), 'acPeak');
  for (const [k, d] of Object.entries(byLabel)) d.under = withAc.filter(s => s.label === k && s.acPeak < thr).length / d.n;
  return { n: withAc.length, byLabel };
}

const pct = (a, b) => b ? `${a}/${b}（${Math.round(a / b * 100)}%）` : '—';
const f1 = v => Number.isFinite(v) ? v.toFixed(1) : '—', f2 = v => Number.isFinite(v) ? v.toFixed(2) : '—', f0 = v => Number.isFinite(v) ? v.toFixed(0) : '—';
const dist = (d, fmt = f1) => d ? `${fmt(d.med)}（${fmt(d.q1)}–${fmt(d.q3)}、n=${d.n}）` : '—';

/** 件数から「どこまで信じてよいか」の一言 */
export function stageOf(n) {
  if (n >= MIN_RECORD) return `**${n} 件＝「記録」の表に書ける数**（フェーズ2 の完了条件の 20 件に達した）`;
  if (n >= MIN_TENTATIVE) return `**${n} 件＝仮の数字**（10 件以上・20 件未満。「記録」の表にはまだ書かない）`;
  return `**${n} 件＝向きを見るだけ**（10 件未満。的中率は参考にとどめ、本体を動かしてよいのは順 1（C）だけ）`;
}

/** 全部 → Markdown */
export function realCheckReport(samples, { files = [], recordings = null } = {}) {
  const n = samples.length;
  let md = `### 正解ラベル付きの本物の犬（\`docs/accuracy.md\` 冒頭の表の順に。${files.length ? files.join('・') : 'JSON'}）\n\n`;
  if (recordings) md += recordingsReport(recordings);   // 2026-12-29: 録音ファイルの口。samples には呼ぶ側で recordings.samples を足してある
  if (!n) return md + 'ラベル付きの件が 0 件（JSON の形は `store.js` の exportJSON、label は 6 つの気持ちのどれか。録音は `tests/real/<気持ち>/*.wav|m4a|mp3`）。\n';
  const jsonNames = [...new Set(samples.filter(s => s.src !== 'file' || s.t != null).map(s => s.name).filter(Boolean))];
  md += `${stageOf(n)}。JSON: ${jsonNames.join('・') || '—'}、録音 ${samples.filter(s => s.sr).length} 本、src: ${Object.entries(bySrc(samples.map(s => ({ ...s, pred: null })))).map(([k, v]) => `${k} ${v.n}`).join('・')}、正解の内訳: ${CATS.map(c => `${c.label} ${samples.filter(s => s.label === c.k).length}`).join('・')}。\n\n`;

  // 順 0
  const a = ruleOnly(samples), a2 = appPred(samples), b = leaveOneOut(samples);
  md += `#### 順 0: 的中率の基準（あてずっぽう 17%、人間 40% 前後。40% 超なら上出来・30% 台なら普通）\n\n| 測り方 | 的中 | mic | file |\n|---|---|---|---|\n`;
  const srcCells = r => ['mic', 'file'].map(k => { const o = bySrc(r.rows)[k]; return o ? pct(o.hits, o.n) : '—'; }).join(' | ');
  md += `| (a) ルールのみ \`rules(f)\` の 1 位 | **${pct(a.hits, a.n)}** | ${srcCells(a)} |\n`;
  md += `| (a′) アプリがそのとき出した判定 \`pred\`（kNN 込み、飼い主が見た数字） | ${pct(a2.hits, a2.n)} | ${srcCells(a2)} |\n`;
  md += `| (b) kNN あり、1 件ずつ抜いて残りで \`predict()\`（leave-one-out） | **${pct(b.hits, b.n)}** | ${srcCells(b)} |\n\n`;
  for (const [title, r] of [['(a) ルールのみ', a], ['(b) kNN あり（leave-one-out）', b]]) {
    const m = confusion(r.rows);
    md += `(c) 正解 × 判定、${title}（行＝正解、列＝判定。対角が的中）:\n\n| 正解 \\ 判定 | ${CATS.map(c => c.label).join(' | ')} | 件 | 的中 |\n|---|${CATS.map(() => '---').join('|')}|---|---|\n`;
    for (const c of CATS) {
      const row = m[c.k], tot = Object.values(row).reduce((x, y) => x + y, 0);
      if (!tot) continue;
      md += `| **${c.label}** | ${CATS.map(d => row[d.k] ? (d.k === c.k ? `**${row[d.k]}**` : `${row[d.k]}`) : '·').join(' | ')} | ${tot} | ${pct(row[c.k], tot)} |\n`;
    }
    md += '\n';
  }

  // 順 1
  const h = howlCheck(samples);
  md += `#### 順 1: 遠吠え（長い 1 声）→ 直し案 C（1 件で決まる唯一の件）\n\n`;
  if (!h.long.length) md += `howl > 0（1 声が 0.8 秒超・f0 あり）の件は **0 件**。遠吠え・長い うなり の判定（「声が続いていました（x.x秒）」が出たもの）に気持ちを教えてもらった 1 件を待つ。C で 1 位が変わる件も ${h.changed.length} 件（副作用の見込みはここでは測れない）。\n\n`;
  else {
    md += `howl > 0 の件 **${h.long.length}**: いま の 1 位が label と合う ${pct(h.longHitsNow, h.long.length)} → C なら ${pct(h.longHitsC, h.long.length)}。C で 1 位が変わる件 ${h.changed.length}（うち howl = 0 の件＝副作用 ${h.sideEffects}。設計上 0 のはず）。\n\n| 正解 | 1 声 | f0 | howl | いま | C |\n|---|---|---|---|---|---|\n`;
    for (const r of h.long) md += `| ${L(r.label)} | ${f2(r.dur)} 秒 | ${f0(r.f0)} Hz | ${f2(r.howl)} | ${L(r.base)}${r.base === r.label ? ' ✓' : ''} | ${L(r.C)}${r.C === r.label ? ' ✓' : ''} |\n`;
    md += `\n読み方: 遠吠えの label が **さみしい** で C が合い、副作用 0 なら C を本体へ（plan #13b 設計メモ 10 (f)）。威嚇・他 なら 0.4 と 0.8 秒を見直す（1 件では決めず 3 件待つ）。\n\n`;
  }

  // 順 2
  const g = growlCheck(samples);
  md += `#### 順 2: うなり（威嚇）が 威嚇 にならない件 → \`lowP\` の見直し（威嚇 3 件から）\n\n`;
  if (!g.rows.length) md += `威嚇 の件は 0 件。\n\n`;
  else md += `威嚇 の件 ${g.rows.length}: いま 威嚇 に出る ${pct(g.hits, g.rows.length)}。f0 < 200 Hz で 2 回以上の件 ${g.low.length}（うち 警戒 に出ている ${g.lowToAlarm}＝12-07 の弱点そのもの）。f0: ${g.rows.map(r => `${f0(r.f0)} Hz×${r.n}回→${L(r.base)}`).join('、')}。${g.rows.length < 3 ? '3 件に満たないので向きだけ。' : ''}\n\n`;
  // 順 2 (b): 録音の件だけ「ざらつき」acPeak。JSON の件には無い（2026-12-31）
  const ac = acPeakByLabel(samples);
  if (!ac.n) md += `(b) 「ざらつき」acPeak は録音が要る（JSON では測れない）。録音の件 0。\n\n`;
  else {
    md += `(b) label 別の acPeak（録音 ${ac.n} 本。吠えの基準 ${AC_BASE.bark.med.toFixed(2)}（${AC_BASE.bark.q1.toFixed(2)}–${AC_BASE.bark.q3.toFixed(2)}、< ${AC_BASE.thr} が 14%）、うなり ${AC_BASE.growl.toFixed(2)}（< ${AC_BASE.thr} が 61%）。accuracy.md 12-04）:\n\n| 正解 | acPeak 中央値（25–75%、n） | < ${AC_BASE.thr} |\n|---|---|---|\n`;
    for (const c of CATS) if (ac.byLabel[c.k]) md += `| ${c.label} | ${dist(ac.byLabel[c.k], f2)} | ${Math.round(ac.byLabel[c.k].under * 100)}% |\n`;
    md += `\n読み方: 威嚇（うなり）が ${AC_BASE.thr} の下に寄り、警戒・遊ぼう・うれしい（吠え）が ${AC_BASE.bark.q1.toFixed(2)} の上に残るなら、威嚇 に \`rough = clamp((0.6 − acPeak) / 0.3, 0, 1)\` を \`lowP\` と並べる案（設計メモ 8）を机上で当てる。重なるなら うなり はルールでは拾わず kNN に任せる。${ac.n < 5 ? `いまは ${ac.n} 本なので向きだけ（5 本から）。` : ''}\n\n`;
  }

  // 順 3
  const ld = featureByLabel(samples, 'lvlDrop', { thr: 3, fallback: 0 });
  md += `#### 順 3: さみしい（くんくん）→ label 別の lvlDrop（吠えの塊の 75% 点は 2.9 dB。さみしい が 3 dB の上に寄るか）\n\n| 正解 | lvlDrop dB 中央値（25–75%、n） | 3 dB 超 |\n|---|---|---|\n`;
  for (const c of CATS) if (ld[c.k]) md += `| ${c.label} | ${dist(ld[c.k])} | ${Math.round(ld[c.k].over * 100)}% |\n`;
  md += `\n${ld.lonely ? (ld.lonely.n < 3 ? 'さみしい は 3 件未満なので向きだけ。' : '') : 'さみしい の件はまだ無い。'}寄らなければ #13b (iii) はやめて kNN に任せる（11-18 の結論のまま）。\n\n`;
  // 順 3 (b): 録音の件だけ c3（16 kHz）。JSON の件には無い（2026-12-30）
  const withC3 = samples.filter(s => Number.isFinite(s.c3)).map(s => ({ label: s.label, f: { c3: s.c3 } }));
  if (!withC3.length) md += `(b) MFCC c3 は録音が要る（JSON では測れない）。録音の件 0。\n\n`;
  else {
    const cd = featureByLabel(withC3, 'c3', { thr: C3_BASE.mean + 2 * C3_BASE.sd });
    md += `(b) label 別の c3（16 kHz、録音 ${withC3.length} 本。吠えの基準 ${C3_BASE.mean}±${C3_BASE.sd}、CC0 の くんくん 0.2＝+2.8σ）:\n\n| 正解 | c3 中央値（25–75%、n） | 基準 +2σ（${(C3_BASE.mean + 2 * C3_BASE.sd).toFixed(1)}）超 |\n|---|---|---|\n`;
    for (const c of CATS) if (cd[c.k]) md += `| ${c.label} | ${dist(cd[c.k])} | ${Math.round(cd[c.k].over * 100)}% |\n`;
    md += `\n読み方: さみしい・威嚇 が 警戒・要求 より高い側（11-20 の向き）に寄るなら、20 件で kNN 8 次元 vs 9 次元の leave-one-out（c3 の下書き 7）。寄らなければ 9 本目は足さない。${withC3.length < MIN_RECORD ? `いまは ${withC3.length} 本なので向きだけ。` : ''}\n\n`;
  }

  // 順 4
  md += `#### 順 4: 要求 → label 別の gapCv・間隔・1 声の長さ（本物の吠え全体は gapCv 0.58・間隔 509 ms・1 回 145 ms）\n\n| 正解 | gapCv 中央値（25–75%、n） | 間隔 ms | 1 声 ms | 回数 |\n|---|---|---|---|---|\n`;
  const gc = featureByLabel(samples.filter(s => s.f.n >= 3), 'gapCv'), gp = featureByLabel(samples.filter(s => s.f.n >= 2), 'gap'), du = featureByLabel(samples, 'dur'), nn = featureByLabel(samples, 'n');
  for (const c of CATS) if (du[c.k]) md += `| ${c.label} | ${dist(gc[c.k], f2)} | ${gp[c.k] ? `${f0(gp[c.k].med * 1000)}（${f0(gp[c.k].q1 * 1000)}–${f0(gp[c.k].q3 * 1000)}、n=${gp[c.k].n}）` : '—'} | ${f0(du[c.k].med * 1000)}（${f0(du[c.k].q1 * 1000)}–${f0(du[c.k].q3 * 1000)}） | ${f1(nn[c.k].med)} |\n`;
  md += `\ngapCv は 3 回以上、間隔は 2 回以上の件だけ。要求 が gapCv で分かれるなら \`regular\` の傾きを本物の分布に寄せる。分かれなければ 要求 はルールでは出さず kNN に任せる。\n`;
  return md;
}

/** tests/real/*.json を読む（無ければ []） */
export function loadDir(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => path.join(dir, f));
}

/** 引数（JSON・フォルダ・<気持ち>/x.wav）→ { jsons, entries }。引数なしなら tests/real。フォルダは tests/real と同じ見方（直下の *.json と <気持ち>/*） */
export function resolveInputs(args, realDir) {
  const jsons = [], entries = [];
  for (const a of args.length ? args : [realDir]) {
    if (a === realDir && !fs.existsSync(a)) continue;   // 既定の tests/real がまだ無い＝0 件
    if (fs.existsSync(a) && fs.statSync(a).isDirectory()) { jsons.push(...loadDir(a)); entries.push(...listRecordings(a)); }
    else if (/\.json$/i.test(a)) jsons.push(a);
    else if (AUDIO_EXT.test(a)) {
      const label = labelOfDir(path.basename(path.dirname(a)));
      if (label) entries.push(recordingEntry(a, label)); else console.warn(`親フォルダが気持ちの名前でないので飛ばす: ${a}`);
    } else console.warn(`読めない引数: ${a}`);
  }
  return { jsons, entries };
}

/** CLI の本体（テストから呼べるように分けた）: 変換 → 読み → 表。戻り値は Markdown */
export async function runCli(args, { realDir, convert = true } = {}) {
  const { jsons, entries } = resolveInputs(args, realDir);
  if (!jsons.length && !entries.length) return null;
  if (convert && entries.some(e => !e.wav)) {
    await convertRecordings(entries);
    for (const e of entries) if (!e.wav) { const w = e.path.replace(/\.[^.]+$/, '.wav'); if (fs.existsSync(w)) e.wav = w; }
  }
  const rec = loadRecordings(entries);
  const samples = [...jsons.flatMap(f => loadLabeled(fs.readFileSync(f, 'utf8'), { name: path.basename(f, '.json') })), ...rec.samples];
  const names = [...jsons.map(f => path.basename(f)), ...(entries.length ? [`録音 ${entries.length} 本`] : [])];
  return { md: realCheckReport(samples, { files: names, recordings: entries.length ? rec : null }), samples, rec };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const r = await runCli(process.argv.slice(2), { realDir: path.join(here, '..', 'real') });
  if (!r) { console.log('正解ラベル付きの JSON・録音が無い（tests/real/*.json はアプリの「学習データをコピー」の中身、録音は tests/real/<気持ち>/*.wav|m4a|mp3）。まだ 0 件。'); process.exit(0); }
  console.log(r.md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, r.md + '\n');
  fs.mkdirSync(path.join(here, 'out'), { recursive: true });
  const { samples, rec } = r;
  fs.writeFileSync(path.join(here, 'out', 'real-check.json'), JSON.stringify({ n: samples.length, recordings: { n: rec.samples.length, zeros: rec.zeros.length, pending: rec.pending.length, broken: rec.broken.length, c3: rec.samples.map(s => ({ label: s.label, c3: s.c3, z: c3z(s.c3) })), acPeak: rec.samples.map(s => ({ label: s.label, acPeak: s.acPeak })) }, ruleOnly: ruleOnly(samples), leaveOneOut: leaveOneOut(samples), howl: howlCheck(samples) }, null, 1));
}
