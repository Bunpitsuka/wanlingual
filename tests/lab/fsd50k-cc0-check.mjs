// lab-yamnet が成果物 fsd50k-cc0（12-07 に手で 1 回起こした lab-fsd50k-audio が残した CC0 の犬 86 本の WAV、90 日）から
// tests/lab/data/fsd50k/cc0/<Freesound ID>.wav に置いたものの一覧（本数・長さ・sr、eval.csv の Bark／Growling の印）を Summary に出す（2026-12-08、datasets.md 次の一手 2）。
// まだ本体の検出器にも YAMNet にも通さない（1 歩目。次の歩で features-check.mjs・yamnet-check.mjs に ESC-50 とは別の行で入れる）。
//
//   node tests/lab/fetch-data.mjs           # ground truth zip（eval.csv。無くても一覧は出る）
//   （ワークフローが gh run download で成果物を data/fsd50k/cc0/ に置く）
//   node tests/lab/fsd50k-cc0-check.mjs     # → out/fsd50k-cc0-list.json、Summary
//
// 成果物が取れていない夜（90 日が切れた・取得失敗）は「取れていない」の 1 行だけ出して正常終了する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA, listData } from './fetch-data.mjs';
import { wavHeader } from './wav.mjs';
import { zipIndex, zipExtract, isJunk } from './playpant.mjs';
import { parseGroundTruth, pickFsd50kFiles, fsd50kCc0Report } from './fsd50k.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runId = process.env.FSD50K_CC0_RUN_ID || null;
const files = listData({ fsd50k: true }).filter(d => d.source === 'FSD50K-CC0');

/** eval.csv（ground truth zip の中）の fname → labels。zip が無ければ null */
function evalLabels() {
  const dir = path.join(DATA, 'fsd50k');
  const recFile = path.join(dir, 'record.json');
  const names = pickFsd50kFiles(fs.existsSync(recFile) ? fs.readFileSync(recFile, 'utf8') : null);
  const gtZip = path.join(dir, names.groundTruth);
  if (!fs.existsSync(gtZip)) return null;
  const buf = fs.readFileSync(gtZip);
  const e = zipIndex(buf).filter(x => !isJunk(x.name)).find(x => /^eval\.csv$/i.test(x.name.split('/').pop()));
  if (!e) return null;
  return new Map(parseGroundTruth(zipExtract(buf, e).toString('utf8')).rows.map(r => [r.fname, r.labels]));
}

const labels = files.length ? evalLabels() : null;
const rows = files.map(d => {
  const row = { id: d.id, file: d.file, seconds: null, sr: null };
  try { const h = wavHeader(fs.readFileSync(d.path), d.file); row.seconds = Math.round(h.seconds * 100) / 100; row.sr = h.sr; row.ch = h.ch; row.bits = h.bits; } catch (e) { row.error = e.message; }
  if (labels) row.labels = labels.get(d.id) ?? labels.get(d.file) ?? null;
  return row;
});
const md = `### FSD50K の CC0 の犬の一覧（成果物 fsd50k-cc0 から。2026-12-08）\n` + fsd50kCc0Report(rows.map(r => ({ ...r, labels: Array.isArray(r.labels) ? r.labels : undefined })), { runId })
  + (rows.some(r => r.error) ? `- ヘッダが読めなかった本: ${rows.filter(r => r.error).map(r => `${r.id}（${r.error}）`).join('、')}\n` : '');
fs.mkdirSync(path.join(here, 'out'), { recursive: true });
fs.writeFileSync(path.join(here, 'out/fsd50k-cc0-list.json'), JSON.stringify({ at: new Date().toISOString(), runId, n: rows.length, rows }, null, 1));
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
