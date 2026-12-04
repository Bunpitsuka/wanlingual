// FSD50K のメタデータ（ground truth zip と metadata zip。音声は落とさない）を読んで、犬系クラスのクリップ数をライセンスごとに Summary に出す（2026-12-03、datasets.md 次の一手 2）。
// 目的: 商用で使える素材（CC0、次いで CC BY）の在庫調べ。データは先に tests/lab/fetch-data.mjs が tests/lab/data/fsd50k/ に落とす（Zenodo に届かなければ無いので、何も出さずに終わる）。
//
//   node tests/lab/fetch-data.mjs && node tests/lab/fsd50k-check.mjs
//
// 出力: 標準出力に Markdown、$GITHUB_STEP_SUMMARY があれば追記、tests/lab/out/fsd50k-dogs.json に件数と ID（題名・投稿者は書かない）。
// 本物のファイルの形（zip の中のパス、JSON のキー）はこの作業環境から確かめられないので、名前で探し、見つからなければ zip の中身の一覧を Summary に出して次の夜に直す。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA } from './fetch-data.mjs';
import { zipIndex, zipExtract, isJunk } from './playpant.mjs';
import { FSD50K, parseVocabulary, parseGroundTruth, clipLicenses, countDogClips, fsd50kReport, pickFsd50kFiles, recordFiles, fmtBytes } from './fsd50k.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(DATA, 'fsd50k');
const recFile = path.join(dir, 'record.json');
const recText = fs.existsSync(recFile) ? fs.readFileSync(recFile, 'utf8') : null;
const names = pickFsd50kFiles(recText);
const recFilesList = recordFiles(recText);
const gtZip = path.join(dir, names.groundTruth), metaZip = path.join(dir, names.metadata);
/** Zenodo の記録のファイル一覧（名前と大きさ）と、このランナーの空きディスク。eval 音声 zip（約 5 GB）の見積もり用（2026-12-05）。ground truth zip が無い夜でも出す */
function recordListMd() {
  let md = '';
  if (recFilesList.length) {
    // eval 音声 zip（約 5 GB）の見積もり（2026-12-05、datasets.md 次の一手 2）: 分割 .z01 + .zip か 1 本か、合計が Actions のディスクに入るか
    const audio = recFilesList.filter(f => /audio/i.test(f.key));
    const total = recFilesList.reduce((p, f) => p + (f.size ?? 0), 0);
    let free = null; try { const st = fs.statfsSync(here); free = st.bavail * st.bsize; } catch {}
    md += `- Zenodo の記録のファイル一覧（${recFilesList.length} 本、合計 ${fmtBytes(total)}）: ${recFilesList.map(f => `${f.key}（${fmtBytes(f.size)}）`).join('、')}\n`;
    md += `- 音声の zip: ${audio.length ? audio.map(f => `${f.key} ${fmtBytes(f.size)}`).join('、') + `（eval 系の合計 ${fmtBytes(audio.filter(f => /eval/i.test(f.key)).reduce((p, f) => p + (f.size ?? 0), 0))}）` : '（名前に audio の付くものが無い）'}。このランナーの空きディスク: ${free == null ? '?' : fmtBytes(free)}（落とす＋展開で eval 系の合計の約 2 倍が要る）\n`;
  } else if (names.keys.length) md += `- Zenodo の記録のファイル一覧: ${names.keys.join('、')}\n`;
  return md;
}
if (!fs.existsSync(gtZip)) {
  const md = 'FSD50K の ground truth zip が無い（Zenodo に届かなかったか、まだ落としていない）。先に node tests/lab/fetch-data.mjs\n' + recordListMd();
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY && recFilesList.length) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### FSD50K のメタデータ\n${md}\n`);
  process.exit(0);
}

/** zip の中からパスの末尾が名前（正規表現）に合う 1 件を文字列で */
function readEntry(zbuf, idx, re) {
  const e = idx.find(x => re.test(x.name.split('/').pop()));
  return e ? { name: e.name, text: zipExtract(zbuf, e).toString('utf8') } : null;
}
const listOf = idx => idx.map(e => `${e.name}（${e.usize >= 1e6 ? (e.usize / 1e6).toFixed(1) + ' MB' : Math.round(e.usize / 1e3) + ' KB'}）`).join('、');

const gtBuf = fs.readFileSync(gtZip);
const gtIdx = zipIndex(gtBuf).filter(e => !isJunk(e.name));
const vocab = readEntry(gtBuf, gtIdx, /^vocabulary\.csv$/i);
const dev = readEntry(gtBuf, gtIdx, /^dev\.csv$/i);
const evl = readEntry(gtBuf, gtIdx, /^eval\.csv$/i);
let md = `### FSD50K のメタデータ（犬系クラスの在庫調べ、2026-12-03）\n- FSD50K の ground truth zip（${(gtBuf.length / 1e6).toFixed(1)} MB）: ${gtIdx.length} ファイル: ${listOf(gtIdx)}\n`;
let metaIdx = [], metaBuf = null;
if (fs.existsSync(metaZip)) {
  metaBuf = fs.readFileSync(metaZip);
  metaIdx = zipIndex(metaBuf).filter(e => !isJunk(e.name));
  md += `- FSD50K の metadata zip（${(metaBuf.length / 1e6).toFixed(1)} MB）: ${metaIdx.length} ファイル: ${listOf(metaIdx)}\n`;
} else md += `- FSD50K の metadata zip は無い（ライセンスはここに入っているはず。届かなかった）\n`;
md += recordListMd();

if (!vocab || !dev) {
  md += `- **vocabulary.csv / dev.csv が zip の中に見つからない** → 上の一覧の名前に合わせて fsd50k-check.mjs の正規表現を直す\n`;
} else {
  const vocabRows = parseVocabulary(vocab.text);
  const devGt = parseGroundTruth(dev.text), evalGt = evl ? parseGroundTruth(evl.text) : { header: [], rows: [] };
  md += `- vocabulary: ${vocabRows.length} クラス（例: ${vocabRows.slice(0, 5).map(v => v.label).join('、')}）。dev.csv の列: ${devGt.header.join('、') || '（ヘッダ無し）'}、${devGt.rows.length.toLocaleString()} 行${evl ? `。eval.csv の列: ${evalGt.header.join('、') || '（ヘッダ無し）'}、${evalGt.rows.length.toLocaleString()} 行` : '。eval.csv は無い'}\n`;
  const devInfo = metaBuf ? readEntry(metaBuf, metaIdx, /^dev.*clips.*info.*\.json$/i) : null;
  const evalInfo = metaBuf ? readEntry(metaBuf, metaIdx, /^eval.*clips.*info.*\.json$/i) : null;
  if (metaBuf && !devInfo) md += `- **metadata zip の中に dev の clips_info JSON が見つからない**（ライセンスは全部「その他」になる）→ 上の一覧の名前に合わせて正規表現を直す\n`;
  const devLic = clipLicenses(devInfo?.text ?? '{}'), evalLic = clipLicenses(evalInfo?.text ?? '{}');
  if (devInfo) {
    // JSON の形の確認（1 件目のキー。題名・説明・投稿者の値は出さない）
    try { const d = JSON.parse(devInfo.text); const first = Array.isArray(d) ? d[0] : d[Object.keys(d)[0]]; md += `- clips_info の 1 件のキー: ${first && typeof first === 'object' ? Object.keys(first).join('、') : '（読めない）'}、ライセンスの値の例: ${first?.license ?? '（license キーが無い）'}\n`; } catch { md += `- clips_info の JSON が読めない\n`; }
  }
  const res = countDogClips(vocabRows, [{ name: 'dev', rows: devGt.rows, lic: devLic }, ...(evl ? [{ name: 'eval', rows: evalGt.rows, lic: evalLic }] : [])]);
  md += '\n' + fsd50kReport(res);
  fs.mkdirSync(path.join(here, 'out'), { recursive: true });
  fs.writeFileSync(path.join(here, 'out/fsd50k-dogs.json'), JSON.stringify({ at: new Date().toISOString(), record: FSD50K.record, labels: res.labels, classes: res.classes, dogUnion: res.dogUnion, dogIds: res.dogIds, licensesSeen: res.licensesSeen, unknown: res.unknown, sets: res.sets }, null, 1));
}
md += `- 出典: ${FSD50K.url}（${FSD50K.license}。ground truth・論文は CC BY 4.0）\n`;
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
