// 本物の犬の音を、本体アプリの吠え検出（app/js/features.js）と判定ルール（app/js/classify.js）に通して表にする。
// YAMNet は使わないので、この環境でもネット無しで動く（データは先に tests/lab/fetch-data.mjs で取得）。
//
//   node tests/lab/fetch-data.mjs && node tests/lab/features-check.mjs
//
// 出力: 標準出力に Markdown、$GITHUB_STEP_SUMMARY があれば追記、tests/lab/out/features-result.json に生データ。
// 気持ちラベル付きのデータは無いので「的中率」は出せない。見るのは (1) 本物の犬で吠えを拾えるか、
// (2) 犬以外の音を「吠え」として拾ってしまう割合、(3) 本物の犬の特徴量の分布（合成音とのずれ）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeSamples } from '../../app/js/features.js';
import { rules, top, CAT } from '../../app/js/classify.js';
import { readWav } from './wav.mjs';
import { listData } from './fetch-data.mjs';
import { eventDistReport, eventToneReport, mfccReport, lvlDropReport, playpantFeatureReport } from './report.mjs';
import { clustersFromEvents, resampleTo16k, YAMNET_SR } from '../../app/lab/yamnet.js';
import { mfccOfEvents } from '../../tools/mfcc-bench.mjs';
import { toneOfEvents, growlReport } from './growl.mjs';
import { fsd50kKind, fsd50kFeatureReport } from './fsd50k.mjs';
import { secondStage, thrCapReport } from './thrcap.mjs';
import { howlRuleReport } from './howlrule.mjs';
import { octaveCompare, octaveReport } from './octave.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// 2026-11-26: Dog play pant の切り出し（playpant-check.mjs が置く）は別に数えて別の表に出す（ESC-50・CC0 の集計・要点 3 行・features-result.json は変えない）
// 2026-12-09: FSD50K の CC0 の犬 86 本（成果物 fsd50k-cc0 から置いたもの）も別に数えて別の表に出す（2 歩目。ESC-50・CC0 の集計・要点 3 行・features-result.json は変えない）
const all = listData({ playpant: true, fsd50k: true });
const data = all.filter(d => d.source !== 'PlayPant' && d.source !== 'FSD50K-CC0'), ppData = all.filter(d => d.source === 'PlayPant'), fsdData = all.filter(d => d.source === 'FSD50K-CC0');
if (!data.length) { console.log('データ無し。先に node tests/lab/fetch-data.mjs'); process.exit(0); }

const analyze = d => {
  const { x, sr } = readWav(d.path);
  const a = analyzeSamples(x, sr);
  const f = a.feats;
  const r = f.n ? rules(f) : null;
  const events = a.events.map(e => ({ start: +e.start.toFixed(3), dur: +e.dur.toFixed(3), f0: Math.round(e.f0), cent: Math.round(e.cent), level: +e.level.toFixed(4) }));
  // MFCC（plan #13 の材料、2026-11-15）: 声 1 回ごとのフレームだけの 13 係数の平均。本体には入れていない（tools/mfcc-bench.mjs）
  // 2026-11-20: 係数は sr で変わる（accuracy.md 2026-11-19）ので、YAMNet と同じく 16 kHz に落としてから出す（frame 512 / hop 128 ≒ 44.1 kHz の 1024 / 256 と同じ 32 ms / 8 ms）。
  // ESC-50 は 44.1 kHz、CC0 5 本は 48 kHz（run 44588069791）で、そのままでは比べられなかった。events は秒なのでそのまま使える
  const MFCC = { sr: YAMNET_SR, frame: 512, hop: 128 };
  const m = mfccOfEvents(resampleTo16k(x, sr), MFCC.sr, a.events, { frame: MFCC.frame, hop: MFCC.hop });
  const mfcc = { ...MFCC, frames: m.frames, mean: Array.from(m.mean, v => +v.toFixed(2)), sd: Array.from(m.sd, v => +v.toFixed(2)) };
  // 塊ごとの lvlDrop（plan #13b の材料、2026-11-16）: 本体 mic.js と同じ区切り（0.7 秒あいたら切る、前 0.25 秒・後 0.12 秒）の塊を
  // 切り出して、本体と同じ analyzeSamples() を掛け直す（しきい値は塊の中で決まるので、ファイル全体の events を分けるより本体に近い）
  // 2026-12-09: 塊ごとの 長さ・間隔・f0・cent と本体 rules() の 1 位も持つ（FSD50K の 0.3〜30 秒のファイルは塊の数字で見るため。既存の表は lvlDrop しか読まないので不変）
  const clusterDrops = clustersFromEvents(a.events, x.length / sr).map(c => {
    const sub = x.subarray(Math.round(c.start * sr), Math.round(c.end * sr));
    const ca = analyzeSamples(sub, sr);
    const cf = ca.feats, cr = cf.n ? rules(cf) : null;
    // cap（2026-12-11、plan #13b 設計メモ 9）: 本体が 0 回の塊を しきい値の「2 段目」（20% 点 × 4 をピーク × 0.5 で頭打ち）で数え直した回数 n2。本体は触っていない
    // gapCv（2026-12-14）: howlrule.mjs が塊の特徴量でルールの直し案を当て直すために持つ（既存の表は読まない）
    // oct（2026-12-25、plan #13b 設計メモ 8）: 声 1 回の f0 の「オクターブ飛び」の直し案 A／A′／B／C／D／D′（D・D′ は 12-26）を塊に当て、元の sr ともう一方の sr（44.1 ↔ 48 kHz）で 1 位を比べる材料（octave.mjs）。既存の表は読まない。本体は触っていない
    const oct = octaveCompare(sub, sr);
    return { start: +c.start.toFixed(3), end: +c.end.toFixed(3), n: cf.n, lvlDrop: +cf.lvlDrop.toFixed(2), dur: +cf.dur.toFixed(3), gap: cf.n >= 2 ? +cf.gap.toFixed(3) : null, gapCv: +cf.gapCv.toFixed(2), f0: Math.round(cf.f0), cent: Math.round(cf.cent), top: cr ? top(cr).k : null, topP: cr ? +Math.max(...Object.values(cr)).toFixed(2) : null, cap: secondStage(sub, sr), oct: { sr: oct.sr, to: oct.to, at: { ...oct.at, feats: undefined }, up: { ...oct.up, feats: undefined } } };
  });
  // peakDb（2026-11-27）: フレーム RMS のピークを dBFS で。本体の絶対しきい値 0.004 ≒ −48 dBFS の下なら検出器は何も拾えない（くんくん 1/7 の理由を見る列）
  const peakDb = a.peak > 0 ? +(20 * Math.log10(a.peak)).toFixed(1) : -120;
  // tone（2026-12-04、plan #13b 設計メモ 8）: 声 1 回ごとに本体と同じ窓で、本体の pitch() と直し案 pitchStrict()（貼り付き対策）、「ざらつき」acPeak を出す（うなり を拾う数字の下調べ。本体は変えていない）
  const tone = toneOfEvents(x, sr, a);
  // cap（2026-12-11）: ファイル全体（Dog play pant の切り出しは 1 行 = 1 塊）の本体の回数 n と 2 段目の回数 n2・headroom（thrcap.mjs）
  const cap = secondStage(x, sr);
  return { ...d, path: undefined, sr, seconds: +(x.length / sr).toFixed(2), events, mfcc, clusterDrops, tone, cap, n: f.n, lvlDrop: +f.lvlDrop.toFixed(2), dur: +f.dur.toFixed(3), gap: +f.gap.toFixed(3), f0: Math.round(f.f0), cent: Math.round(f.cent), gapCv: +f.gapCv.toFixed(2), peak: +a.peak.toFixed(3), peakDb, thr: +a.thr.toFixed(4), top: r ? top(r).k : null, topP: r ? +Math.max(...Object.values(r)).toFixed(2) : null };
};
const rows = data.map(analyze);
const ppRows = ppData.map(analyze);
// FSD50K の種類（吠え／吠え+うなり／うなり／Dog だけ）は fsd50k-cc0-check.mjs が out/fsd50k-cc0-list.json に残した eval.csv の印から（無ければ（印なし））
const fsdLabels = (() => { try { return new Map(JSON.parse(fs.readFileSync(path.join(here, 'out/fsd50k-cc0-list.json'), 'utf8')).rows.map(r => [String(r.id), r.labels])); } catch { return new Map(); } })();
const fsdRows = fsdData.map(d => { const r = analyze(d); r.fsdKind = fsd50kKind(fsdLabels.get(String(d.id))); return r; });

const pct = (a, b) => b ? `${a}/${b}（${Math.round(a / b * 100)}%）` : '—';
const q = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const fmtDist = arr => arr.length ? `中央値 ${q(arr, 0.5)}（25–75%: ${q(arr, 0.25)}–${q(arr, 0.75)}、n=${arr.length}）` : '—';

const dogs = rows.filter(r => r.category.startsWith('dog'));
const others = rows.filter(r => !r.category.startsWith('dog'));
const detected = r => r.n > 0;
let md = `### 本体の吠え検出・判定ルールに本物の音を通した結果\n\n`;
md += `- 本物の犬（${[...new Set(dogs.map(d => d.source))].join('+')}）: 吠えを 1 回以上拾えた ${pct(dogs.filter(detected).length, dogs.length)}\n`;
md += `- 犬以外（ESC-50 ${[...new Set(others.map(o => o.category))].length} クラス）: 「吠え」として拾ってしまった ${pct(others.filter(detected).length, others.length)}（音量だけの検出なので当然拾う。これが YAMNet で除外したい分）\n`;
const dd = dogs.filter(detected);
md += `- 本物の犬の特徴量: ピッチ f0 ${fmtDist(dd.map(r => r.f0).filter(v => v > 0))} Hz ／ 1 回の長さ ${fmtDist(dd.map(r => Math.round(r.dur * 1000)))} ms ／ 5 秒中の回数 ${fmtDist(dd.map(r => r.n))} ／ 間隔 ${fmtDist(dd.filter(r => r.n >= 2).map(r => Math.round(r.gap * 1000)))} ms ／ 明るさ cent ${fmtDist(dd.map(r => r.cent))} Hz\n`;
md += `- ピッチが取れなかった（f0=0）犬: ${pct(dd.filter(r => r.f0 === 0).length, dd.length)}\n`;
const topCount = {};
for (const r of dd) topCount[r.top] = (topCount[r.top] || 0) + 1;
md += `- ルールだけの判定の内訳（犬、正解ラベル無し）: ${Object.entries(topCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${CAT[k]?.label ?? k} ${v}`).join('、')}\n\n`;
md += `| ファイル | 種類 | 回数 | 長さ(ms) | 間隔(ms) | f0(Hz) | cent(Hz) | gapCv | ルール判定 |\n|---|---|---|---|---|---|---|---|---|\n`;
md += rows.map(r => `| ${r.file} | ${r.category} | ${r.n} | ${Math.round(r.dur * 1000)} | ${r.n >= 2 ? Math.round(r.gap * 1000) : '—'} | ${r.f0 || '—'} | ${r.cent || '—'} | ${r.n >= 3 ? r.gapCv : '—'} | ${r.top ? `${CAT[r.top].label} ${Math.round(r.topP * 100)}%` : '—'} |`).join('\n') + '\n';
md += eventDistReport(rows); // CC0 5 本があれば（Actions では届く）、声 1 回ごとの長さ・間隔の分布を足す
md += eventToneReport(rows); // 同じく、声 1 回ごとの f0・cent・level の分布（さみしい＝音量の小ささ／威嚇＝低さ が見えるか）
md += mfccReport(rows); // MFCC c1〜c12 の平均が くんくん／うなり で吠え（ESC-50 40 本）から離れるか（#13。分かれなければ本体に入れない）
md += lvlDropReport(rows); // 塊ごとの lvlDrop が くんくん／うなり で吠えより大きいか（#13b。`uneven` の境目 1.5→5.5 dB をこの数字で決める）
md += playpantFeatureReport(ppRows, rows); // Dog play pant の切り出し（種類ごと 20 本まで、複数頭）の lvlDrop・MFCC（2026-11-26。無ければ空）
md += growlReport(ppRows, rows).md; // うなり を拾う数字（ピッチの直し案の貼り付き・取れない、acPeak、cent）を種類ごとに（2026-12-04。基準 ESC-50・参考 CC0 の行つき）
md += fsd50kFeatureReport(fsdRows, rows); // FSD50K の CC0 の犬 86 本（商用可）を塊ごとに。種類は eval.csv の印、基準 ESC-50 の行つき（2026-12-09。無ければ空）
md += thrCapReport(rows, ppRows, fsdRows); // しきい値の「2 段目」（20% 点 × 4 をピーク × 0.5 で頭打ち）で拾えるようになる塊と副作用（plan #13b 設計メモ 9、2026-12-11。本体は触っていない）
md += howlRuleReport(rows, ppRows, fsdRows); // 「遠吠え が 威嚇 に落ちる」件の直し案 A／B／C で 1 位が変わる単位の数（plan #13b 設計メモ 5 の続き、2026-12-14。机上、本体は触っていない）
// 声 1 回の f0 の「オクターブ飛び」の直し案 A／A′／B／C／D／D′（plan #13b 設計メモ 8 の 12-24、2026-12-25。D・D′ は 12-26。机上、本体は触っていない）: 種類ごとに「元の sr で 1 位が変わる塊（副作用）」と「sr を変えて 1 位が変わる塊（狙い）」
const octItems = list => list.flatMap(r => (r.clusterDrops ?? []).map(c => ({ label: `${r.file.replace(/\.wav$/, '')} @${c.start.toFixed(2)}`, oct: c.oct })));
md += octaveReport([
  { name: 'ESC-50 の吠えの塊', items: octItems(rows.filter(r => r.source === 'ESC-50' && r.category === 'dog')) },
  { name: 'ESC-50 の犬以外の塊', items: octItems(rows.filter(r => r.source === 'ESC-50' && r.category !== 'dog')) },
  { name: '（参考）CC0 5 本の塊（48 kHz 録り → 44.1 kHz）', items: octItems(rows.filter(r => r.source === 'CC0')) },
  ...[...new Set(ppRows.map(r => r.category))].map(cat => ({ name: `Dog play pant ${cat}（48 kHz 録り → 44.1 kHz）`, items: octItems(ppRows.filter(r => r.category === cat)) })),
  ...[...new Set(fsdRows.map(r => r.fsdKind))].map(kind => ({ name: `FSD50K CC0 ${kind ?? '（印なし）'}`, items: octItems(fsdRows.filter(r => r.fsdKind === kind)) })),
]).md;
console.log(md);
fs.mkdirSync(path.join(here, 'out'), { recursive: true });
fs.writeFileSync(path.join(here, 'out/features-result.json'), JSON.stringify({ at: new Date().toISOString(), rows }, null, 1));
if (ppRows.length) fs.writeFileSync(path.join(here, 'out/playpant-features.json'), JSON.stringify({ at: new Date().toISOString(), rows: ppRows }, null, 1));
if (fsdRows.length) fs.writeFileSync(path.join(here, 'out/fsd50k-features.json'), JSON.stringify({ at: new Date().toISOString(), rows: fsdRows }, null, 1));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
