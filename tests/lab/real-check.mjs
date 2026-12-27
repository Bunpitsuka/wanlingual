// real-check.mjs — 正解ラベル付きの本物の犬で、`docs/accuracy.md` 冒頭「正解ラベルが来たら、何を順に測るか」の表を出す（2026-12-28。純粋関数、tests/lab だけ。本体は触っていない）
//
// 入力はアプリの「学習データをコピー」の JSON（`store.js` の exportJSON: { app, v, dog, samples:[{ t, label, pred, f: 特徴量 8 つ, src }] }）。
// 音声は入っていない。社長がボタンでコピーして `tests/real/<名前>.json` に置く（gitignore）。録音ファイル（`tests/real/<気持ち>/*.wav`）の口は
// 録音が来た夜に足す（本体と同じ analyzeSamples() に通して同じ形の samples にすれば、下は全部そのまま使える）。
//
//   node tests/lab/real-check.mjs [file.json ...]     既定: tests/real/*.json。無ければその旨を出して 0 で終わる
//
// 出す表（accuracy.md の表の順）:
//   順 0 (a) ルールのみ rules(f) の 1 位 ＝ label の割合 / (a′) アプリがそのとき出した判定 pred ＝ label（飼い主が見た数字。kNN 込み）
//        (b) kNN あり: 1 件ずつ抜いて残りを samples にした predict(f, 残り)（leave-one-out。本体と同じ n/(n+8) ブレンド）
//        (c) 気持ち別の 6×6 の表（正解 × 判定。何が何に化けるか） (d) src（mic／file）別
//   順 1 遠吠え: howl > 0 の件（1 声 0.8 秒超・f0 あり）の いま／直し案 C の 1 位 と label、C で 1 位が変わる件数（副作用）
//   順 2 うなり: 威嚇 の件の f0・n と いま の 1 位（f0 < 200 Hz・n ≥ 2 で 警戒 に出ていれば 12-07 の弱点そのもの）
//   順 3 さみしい: label 別の lvlDrop（中央値・25–75%・3 dB 超の割合）
//   順 4 要求: label 別の gapCv・gap・dur
// 件数の目安: 10 件で「仮」、20 件で accuracy.md の「記録」の表に書く。20 件に満たないうちは 1 件で決めてよいのは順 1（C）だけ。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATS, CAT, rules, predict, top } from '../../app/js/classify.js';
import { importJSON } from '../../app/js/store.js';
import { howlTerm, rulesVariant, VARIANTS } from './howlrule.mjs';

export const FEAT_KEYS = ['n', 'dur', 'gap', 'f0', 'cent', 'gapCv', 'durCv'];   // lvlDrop は 2026-11-15 より前の件には無い（無ければ 0 で読む＝本体と同じ）
export const MIN_TENTATIVE = 10, MIN_RECORD = 20;
export const L = k => CAT[k]?.label ?? k;

/** JSON の文字列 → ラベル付きの件 [{ label, pred, f, src, t, name }]。本体 importJSON の検査に加えて、label が 6 つのどれかで特徴量 7 つが数であることを見る */
export function loadLabeled(text, { name = '' } = {}) {
  return importJSON(text)
    .filter(s => CAT[s.label] && FEAT_KEYS.every(k => Number.isFinite(s.f[k])))
    .map(s => ({ label: s.label, pred: CAT[s.pred] ? s.pred : null, f: s.f, src: s.src === 'file' ? 'file' : 'mic', t: s.t ?? null, name }));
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
export function realCheckReport(samples, { files = [] } = {}) {
  const n = samples.length;
  let md = `### 正解ラベル付きの本物の犬（\`docs/accuracy.md\` 冒頭の表の順に。${files.length ? files.join('・') : 'JSON'}）\n\n`;
  if (!n) return md + 'ラベル付きの件が 0 件（JSON の形は `store.js` の exportJSON、label は 6 つの気持ちのどれか）。\n';
  md += `${stageOf(n)}。ファイル: ${[...new Set(samples.map(s => s.name).filter(Boolean))].join('・') || '—'}、src: ${Object.entries(bySrc(samples.map(s => ({ ...s, pred: null })))).map(([k, v]) => `${k} ${v.n}`).join('・')}、正解の内訳: ${CATS.map(c => `${c.label} ${samples.filter(s => s.label === c.k).length}`).join('・')}。\n\n`;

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

  // 順 3
  const ld = featureByLabel(samples, 'lvlDrop', { thr: 3, fallback: 0 });
  md += `#### 順 3: さみしい（くんくん）→ label 別の lvlDrop（吠えの塊の 75% 点は 2.9 dB。さみしい が 3 dB の上に寄るか）\n\n| 正解 | lvlDrop dB 中央値（25–75%、n） | 3 dB 超 |\n|---|---|---|\n`;
  for (const c of CATS) if (ld[c.k]) md += `| ${c.label} | ${dist(ld[c.k])} | ${Math.round(ld[c.k].over * 100)}% |\n`;
  md += `\n${ld.lonely ? (ld.lonely.n < 3 ? 'さみしい は 3 件未満なので向きだけ。' : '') : 'さみしい の件はまだ無い。'}寄らなければ #13b (iii) はやめて kNN に任せる（11-18 の結論のまま）。MFCC c3 は録音が要る（JSON では測れない）。\n\n`;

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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const files = process.argv.length > 2 ? process.argv.slice(2) : loadDir(path.join(here, '..', 'real'));
  if (!files.length) { console.log('正解ラベル付きの JSON が無い（tests/real/*.json。アプリの「学習データをコピー」の中身）。まだ 0 件。'); process.exit(0); }
  const samples = files.flatMap(f => loadLabeled(fs.readFileSync(f, 'utf8'), { name: path.basename(f, '.json') }));
  const md = realCheckReport(samples, { files: files.map(f => path.basename(f)) });
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  fs.mkdirSync(path.join(here, 'out'), { recursive: true });
  fs.writeFileSync(path.join(here, 'out', 'real-check.json'), JSON.stringify({ n: samples.length, ruleOnly: ruleOnly(samples), leaveOneOut: leaveOneOut(samples), howl: howlCheck(samples) }, null, 1));
}
