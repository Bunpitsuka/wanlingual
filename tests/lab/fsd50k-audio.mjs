// FSD50K の eval 音声 zip（6.26 GB・分割 2 つ。fetch-data.mjs が FSD50K_AUDIO=1 で落とす）から、商用可（既定は CC0 だけ）の犬のクリップだけを
// tests/lab/data/fsd50k/cc0/<Freesound ID>.wav に抜いて、本数・合計 MB・長さ・所要秒を Summary に出す（2026-12-06、datasets.md 次の一手 2）。
// ワークフロー lab-fsd50k-audio（手で起こす）専用。毎晩の lab-yamnet では動かさない。
//
//   node tests/lab/fetch-data.mjs --fsd50k      # FSD50K_AUDIO=1 なら音声 zip も
//   node tests/lab/fsd50k-check.mjs             # → out/fsd50k-dogs.json（犬系の ID をライセンスごとに）
//   node tests/lab/fsd50k-audio.mjs             # → data/fsd50k/cc0/*.wav、out/fsd50k-cc0.json、Summary
//
// 抜くのは CC0（FSD50K_KINDS 既定 "CC0"。"CC0,CC BY" にすれば CC BY も ccby/ に。CC BY は投稿者の表示が要るので既定では抜かない）。
// zip は 6 GB をメモリに読まず、tests/lab/zipbig.mjs が位置指定で読む（zip64・分割対応、CRC 照合）。
// 題名・投稿者は読まない（人の名前になり得る）。音声はリポジトリにも製品にも入れない（この段階では検証用の在庫）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA } from './fetch-data.mjs';
import { pickEvalAudioParts, fsd50kAudioReport, COMMERCIAL_OK } from './fsd50k.mjs';
import { filesReader, zipEntries, zipRead, pickEntriesById } from './zipbig.mjs';
import { wavHeader } from './wav.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(DATA, 'fsd50k');
const KIND_DIR = { CC0: 'cc0', 'CC BY': 'ccby' };
const kinds = (process.env.FSD50K_KINDS || 'CC0').split(',').map(s => s.trim()).filter(k => COMMERCIAL_OK.includes(k));

const recFile = path.join(dir, 'record.json');
const parts = pickEvalAudioParts(fs.existsSync(recFile) ? fs.readFileSync(recFile, 'utf8') : null);
const paths = parts.map(p => path.join(dir, p.key));
const dogsFile = path.join(here, 'out/fsd50k-dogs.json');
const emit = md => { console.log(md); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### FSD50K の eval 音声から商用可の犬のクリップを抜く\n${md}\n`); };

if (!parts.length || !paths.every(p => fs.existsSync(p))) {
  emit(`- eval 音声 zip がそろっていない（${parts.length ? parts.map(p => `${p.key}: ${fs.existsSync(path.join(dir, p.key)) ? 'ある' : '無い'}`).join('、') : '記録 JSON に eval_audio が無い'}）。先に FSD50K_AUDIO=1 node tests/lab/fetch-data.mjs --fsd50k\n`);
  process.exit(0);
}
if (!fs.existsSync(dogsFile)) { emit('- out/fsd50k-dogs.json が無い。先に node tests/lab/fsd50k-check.mjs\n'); process.exit(0); }
const dogs = JSON.parse(fs.readFileSync(dogsFile, 'utf8'));

const t0 = Date.now();
const reader = filesReader(paths);
const fetchFile = path.join(dir, 'eval_audio.fetch.json');
let fetched = []; try { fetched = JSON.parse(fs.readFileSync(fetchFile, 'utf8')).parts ?? []; } catch { }
const res = { parts: parts.map(p => ({ key: p.key, size: fs.statSync(path.join(dir, p.key)).size, seconds: fetched.find(f => f.key === p.key)?.seconds ?? null })), entries: 0, kinds: [], extractSeconds: 0 };
try {
  const entries = zipEntries(reader);
  res.entries = entries.length;
  const index = { at: new Date().toISOString(), record: dogs.record, parts: res.parts, kinds: {} };
  for (const kind of kinds) {
    const t1 = Date.now();
    const ids = dogs.dogIds?.[kind] ?? [];
    const picked = pickEntriesById(entries, ids);
    const outDir = path.join(dir, KIND_DIR[kind]);
    fs.mkdirSync(outDir, { recursive: true });
    const k = { kind, dir: KIND_DIR[kind], stock: ids.length, found: picked.length, extracted: 0, bytes: 0, seconds: 0, wavs: [], errors: [] };
    for (const { entry, id } of picked) {
      try {
        const data = zipRead(reader, entry);
        const h = wavHeader(data, entry.name);
        fs.writeFileSync(path.join(outDir, `${id}.wav`), data);
        k.extracted++; k.bytes += data.length;
        k.wavs.push({ id, seconds: Math.round(h.seconds * 100) / 100, sr: h.sr, ch: h.ch, bits: h.bits });
      } catch (e) { k.errors.push(`${id}: ${e.message}`); }
    }
    k.seconds = (Date.now() - t1) / 1000;
    res.kinds.push(k);
    index.kinds[kind] = { dir: k.dir, stock: k.stock, found: k.found, extracted: k.extracted, bytes: k.bytes, wavs: k.wavs, errors: k.errors };
  }
  res.extractSeconds = (Date.now() - t0) / 1000;
  fs.mkdirSync(path.join(here, 'out'), { recursive: true });
  fs.writeFileSync(path.join(here, 'out/fsd50k-cc0.json'), JSON.stringify(index, null, 1));
} finally { reader.close(); }
emit(fsd50kAudioReport(res));
