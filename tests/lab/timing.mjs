// lab-yamnet の run 時間の内訳（2027-01-01）。run が 27 分 39 秒（12-29）と枠 40 分の 7 割に迫った夜があったので、
// どの step が伸びているかを run のページを開かずに Summary の 1 行と注釈（::notice）で持てるようにする。
// GitHub の steps API を叩かずに、各 step のコマンドをこのスクリプトで包んで所要秒を out/timing.json に積む（ネット不要、ランナーの時計だけ）。
//
//   node tests/lab/timing.mjs run <ラベル> -- <コマンド> [引数 ...]   コマンドをそのまま実行し、所要秒・終了コードを out/timing.json に追記。終了コードは子のまま
//   node tests/lab/timing.mjs report                                 内訳を 1 行（Summary の最後と ::notice）と小さな表に。timing.json が無ければ何も出さない
//
// 合計は 1 つ目の run の開始から report までの壁時計（checkout・setup-node の数秒は含まない）。包んでいない step（gh run download 等）は「その他」に入る。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const LIMIT_MIN = 40;   // .github/workflows/lab-yamnet.yml の timeout-minutes と同じ値（単体テストで一致を固定）
export const WARN_MIN = 30;    // ここを超えたら行の頭に ⚠（12-25 に 30 → 40 に広げた前の枠。7 割の目安）

/** 秒 → "m:ss"（1 時間を超えたら "h:mm:ss"） */
export function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0'), ss = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 記録の形: { start: epoch ms, steps: [{ label, sec, ok }] }。無ければ start = now で作る */
export function addStep(rec, { label, sec, ok = true }, now = Date.now()) {
  const r = rec && typeof rec.start === 'number' ? { start: rec.start, steps: [...(rec.steps || [])] } : { start: now, steps: [] };
  r.steps.push({ label: String(label), sec: Math.max(0, Number(sec) || 0), ok: !!ok });
  return r;
}

/**
 * 内訳の 1 行と表。
 * 戻り値: { md, line, total, other, warn }
 *   line: 「run の内訳: 合計 22:14（枠 40 分の 56%）＝ YAMNet 16:31（74%）・取得 3:51（17%）・検出 1:11（5%）・その他 0:41」
 *         大きい順。合計の 2% 未満かつ 10 秒未満の step は「その他」にまとめる（包んでいない step の時間もここ）。
 *   warn: 合計が WARN_MIN 分を超えたら true（行の頭に ⚠、注釈は ::warning）。失敗した step には ✗ を添える。
 */
export function timingReport(rec, { now = Date.now(), limitMin = LIMIT_MIN, warnMin = WARN_MIN } = {}) {
  if (!rec || typeof rec.start !== 'number' || !Array.isArray(rec.steps) || rec.steps.length === 0) {
    return { md: '', line: '', total: 0, other: 0, warn: false };
  }
  const total = Math.max((now - rec.start) / 1000, rec.steps.reduce((a, s) => a + s.sec, 0));
  const measured = rec.steps.reduce((a, s) => a + s.sec, 0);
  const other = Math.max(0, total - measured);
  const pct = s => total > 0 ? Math.round(100 * s / total) : 0;
  const big = [], small = [];
  for (const s of rec.steps) ((s.sec >= 10 || s.sec >= total * 0.02) ? big : small).push(s);
  big.sort((a, b) => b.sec - a.sec);
  const otherAll = other + small.reduce((a, s) => a + s.sec, 0);
  const parts = big.map(s => `${s.ok ? '' : '✗'}${s.label} ${fmtDur(s.sec)}（${pct(s.sec)}%）`);
  if (otherAll > 0 || small.length) parts.push(`その他 ${fmtDur(otherAll)}`);
  const warn = total > warnMin * 60;
  const failed = rec.steps.filter(s => !s.ok).map(s => s.label);
  const ofLimit = Math.round(100 * total / (limitMin * 60));
  const line = `${warn ? '⚠ ' : ''}run の内訳: 合計 ${fmtDur(total)}（枠 ${limitMin} 分の ${ofLimit}%）＝ ${parts.join('・')}`
    + (failed.length ? `。失敗: ${failed.join('・')}` : '');
  const rows = rec.steps.map(s => `| ${s.ok ? '' : '✗ '}${s.label} | ${fmtDur(s.sec)} | ${pct(s.sec)}% |`);
  rows.push(`| その他（包んでいない step・待ち） | ${fmtDur(other)} | ${pct(other)}% |`);
  const md = [
    '### run 時間の内訳（分:秒。合計は 1 つ目の step の開始から。checkout・setup-node は含まない）',
    '',
    line,
    '',
    '| step | 時間 | 割合 |', '|---|---|---|', ...rows,
    '',
    `${warn ? `**合計が ${warnMin} 分を超えた**（枠 ${limitMin} 分）。` : ''}伸びているのが「取得」なら Zenodo の遅さ、「YAMNet」なら通す本数か CPU の揺れ。`,
  ].join('\n');
  return { md, line, total, other, warn };
}

// ---- CLI ----
const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, 'out', 'timing.json');
const loadRec = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
const saveRec = rec => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(rec, null, 1)); };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'run') {
    const sep = rest.indexOf('--');
    const label = rest.slice(0, sep < 0 ? rest.length : sep).join(' ');
    const cmd = sep < 0 ? [] : rest.slice(sep + 1);
    if (!label || !cmd.length) { console.error('使い方: node tests/lab/timing.mjs run <ラベル> -- <コマンド> [引数 ...]'); process.exit(2); }
    let rec = loadRec();
    if (!rec) { rec = { start: Date.now(), steps: [] }; saveRec(rec); }  // 1 つ目の開始が合計の起点
    const t0 = Date.now();
    const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', env: process.env });
    const sec = (Date.now() - t0) / 1000;
    const code = r.status ?? (r.error ? 127 : 1);
    saveRec(addStep(loadRec() || rec, { label, sec, ok: code === 0 }));
    console.log(`[timing] ${label}: ${fmtDur(sec)}${code === 0 ? '' : `（終了コード ${code}）`}`);
    if (r.error) console.error(`[timing] ${cmd[0]}: ${r.error.message}`);
    process.exit(code);
  } else if (mode === 'report') {
    const { md, line, warn } = timingReport(loadRec());
    if (!md) { console.log('[timing] out/timing.json が無いので内訳は出さない'); process.exit(0); }
    console.log(md);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
    if (process.env.GITHUB_ACTIONS) console.log(`::${warn ? 'warning' : 'notice'} title=run 時間::${line}`);
  } else {
    console.error('使い方: node tests/lab/timing.mjs run <ラベル> -- <コマンド ...> | report');
    process.exit(2);
  }
}
