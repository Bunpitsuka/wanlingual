// フェーズ2試作の確認スクリプト: app/lab/yamnet.html を Chromium で開き、fixtures の WAV を YAMNet に聞かせて
// 「犬らしさ」を表にする。CDN と tfhub.dev に届くネットワークが必要（GitHub Actions の lab-yamnet で回す）。
//
//   node tests/lab/yamnet-check.mjs                 # 本番どおり CDN から読む
//   TFJS_LOCAL=node_modules/@tensorflow/tfjs/dist/tf.min.js node tests/lab/yamnet-check.mjs   # CDN の代わりにローカルの tf.min.js
//
// 2026-11-04 から、本物の音はファイル全体に加えて「吠えの塊」（本体 mic.js の区切り）ごとにも通し、塊単位の犬らしさの表も出す（plan #14 の下調べ）。
// fixtures（合成音）に加えて、tests/lab/data/ に本物の音（node tests/lab/fetch-data.mjs で取得: ESC-50 dog 40 本・犬以外 40 本・CC0 5 本）
// があればそれも通し、犬らしさの分布と「しきい値をいくつにすると犬を何%拾い、犬以外を何%通すか」の表を出す。
//
// 2026-11-30: Dog play pant の切り出し（tests/lab/data/playpant/clips/、playpant-check.mjs が置く）があればそれも通す（(b) の 3 歩目）。
// 本体 dogcheck.js と同じ「前を足して最低 2 秒の実音」（wide/ の同名ファイル）を通す。ESC-50・CC0 の表・要点 3 行とは別の行（rows には混ぜない）。
// 2026-12-01: 塊そのまま（clips/）は wide/ が無い本だけ通す（11-30 の run で「最低 2 秒」との差は うなり +2 本程度と分かり、110 回 ≒ 2.5 分を節約）。
// 両方を通して比べたいときは PLAYPANT_NARROW=1。
// 2026-12-10: FSD50K の CC0 の犬 86 本（data/fsd50k/cc0/、商用可）もあれば通す（3 歩目）。1 本 FSD50K_MAX_CLUSTERS 塊まで（既定 2）、塊が無い本は「ピーク周り」2 秒。
//
// 出力: 標準出力に Markdown の表、$GITHUB_STEP_SUMMARY があればそこにも追記、tests/lab/out/yamnet-result.json に生データ（切り出しは out/playpant-yamnet.json、FSD50K は out/fsd50k-yamnet.json）。
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './wav.mjs';
import { listData } from './fetch-data.mjs';
import { thresholdReport, clusterReport, minSecReport, clusterCell, dogcheckReport, playpantYamnetReport } from './report.mjs';
import { probeDogcheck } from './dogcheck-probe.mjs';
import { analyzeSamples } from '../../app/js/features.js';
import { clustersFromEvents } from '../../app/lab/yamnet.js';
import { fsd50kKind, pickFsd50kSegments, peakTimeOf, fsd50kYamnetReport } from './fsd50k.mjs';
import { howlYamnetReport } from './howlrule.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PORT = 4174;
const FIXTURES = ['bark4.wav', 'howl.wav', 'mic10s.wav', 'silence.wav'];
/** 塊を広げるときの最低秒数（0 = 塊そのまま、は常に測る） */
const MIN_SECS = [2, 3];

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', 'app'], { cwd: root, stdio: 'ignore' });
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
const rows = [];
let summary = '';
try {
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error') console.error('[page]', m.text()); });
  const tfjsLocalRoute = async p => {
    if (!process.env.TFJS_LOCAL) return;
    const body = fs.readFileSync(path.resolve(root, process.env.TFJS_LOCAL));
    await p.route('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@**', r => r.fulfill({ status: 200, contentType: 'application/javascript', body }));
  };
  await tfjsLocalRoute(page);
  for (let i = 0; i < 50 && !(await fetch(`http://127.0.0.1:${PORT}/lab/yamnet.html`).then(r => r.ok).catch(() => false)); i++) await new Promise(ok => setTimeout(ok, 200));
  await page.goto(`http://127.0.0.1:${PORT}/lab/yamnet.html`);
  await page.waitForFunction(() => window.__lab && (window.__lab.ready || window.__lab.error), null, { timeout: 180_000 });
  const lab = await page.evaluate(() => ({ ready: window.__lab.ready, error: window.__lab.error, tf: window.__lab.tf, status: document.getElementById('status').textContent }));
  console.log('tfjs:', lab.tf, '| ready:', lab.ready, '| status:', lab.status);
  if (!lab.ready) { summary = `YAMNet 読み込み失敗: ${lab.error}`; console.log(summary); process.exitCode = 2; }
  else {
    const inputs = [
      ...FIXTURES.map(f => ({ file: f, path: path.join(root, 'tests/fixtures', f), category: '合成', source: 'fixtures' })),
      ...listData(),
    ];
    const classify = (x, sr) => page.evaluate(([arr, sr]) => window.__lab.classifySamples(Float32Array.from(arr), sr), [Array.from(x), sr]);
    // 2026-11-06: 本体の dogcheck.js（plan #14 ②）を本体のページの中で本物の tfjs・モデルに通す。本物の犬があればその最初の塊（前を足して最低 2 秒）、無ければ合成音
    let dogcheckMd = '';
    try {
      const d = inputs.find(i => i.category.startsWith('dog')) || inputs[0];
      const { x, sr } = readWav(d.path);
      const c = clustersFromEvents(analyzeSamples(x, sr).events, x.length / sr, { minSec: 2 })[0] || { start: 0, end: Math.min(2, x.length / sr) };
      const seg = x.subarray(Math.floor(c.start * sr), Math.floor(c.end * sr));
      const probe = await probeDogcheck(browser, `http://127.0.0.1:${PORT}/`, seg, sr, { route: tfjsLocalRoute });
      const labR = probe.first ? await classify(seg, sr) : null;
      dogcheckMd = dogcheckReport(probe, { file: d.file, labDog: labR?.dog ?? null });
      console.log(dogcheckMd);
    } catch (e) { dogcheckMd = `**本体の dogcheck.js**: 確認スクリプトが失敗（${e?.message || e}）\n\n`; console.log(dogcheckMd); }
    for (const d of inputs) {
      const { x, sr } = readWav(d.path);
      const r = await classify(x, sr);
      // 本体に入れたとき YAMNet が見るのはファイル全体ではなく「吠えの塊」（mic.js の区切り）なので、塊ごとにも通す（plan #14）
      // 2026-11-05: 同じ塊を、前後に広げて最低 MIN_SECS 秒の実音にしたときも通す（塊そのまま＝約 1 秒ゼロ埋めとの比較。plan #14）
      const clusters = [], clustersMin = {};
      if (d.source !== 'fixtures') {
        const a = analyzeSamples(x, sr), total = x.length / sr;
        const run = async (c) => {
          const seg = x.subarray(Math.floor(c.start * sr), Math.floor(c.end * sr));
          const cr = await classify(seg, sr);
          return { start: +c.start.toFixed(2), end: +c.end.toFixed(2), n: c.n, dog: cr.dog, dogSum: cr.dogSum, dogTop: cr.dogTop, ms: cr.ms, top: cr.top.slice(0, 3).map(t => t.name) };
        };
        for (const c of clustersFromEvents(a.events, total)) clusters.push(await run(c));
        for (const m of MIN_SECS) { clustersMin[m] = []; for (const c of clustersFromEvents(a.events, total, { minSec: m })) clustersMin[m].push(await run(c)); }
      }
      rows.push({ file: d.file, category: d.category, source: d.source, seconds: +(x.length / sr).toFixed(2), ...r, clusters: d.source !== 'fixtures' ? clusters : undefined, clustersMin: d.source !== 'fixtures' ? clustersMin : undefined });
    }
    // 2026-11-30: Dog play pant の切り出し（種類ごと。混ざり も）。1 本 = 1 塊。wide/ に同名の「最低 2 秒」があればそれを 1 回（110 本 ≒ 1.5〜2.5 分）。
    // 2026-12-01: 塊そのまま（clips/）は wide/ が無い本だけ通す（dog: null = 測っていない。表では —）。PLAYPANT_NARROW=1 なら従来どおり両方通す
    const ppRows = [];
    const ppInputs = listData({ playpant: true }).filter(d => d.source === 'PlayPant');
    const ppBoth = process.env.PLAYPANT_NARROW === '1';
    const ppT0 = Date.now();
    let ppNarrow = 0;
    for (const d of ppInputs) {
      try {
        const { x, sr } = readWav(d.path);
        const row = { file: d.file, category: d.category, ppType: d.ppType, ppMix: d.ppMix, ppCalls: d.ppCalls, seconds: +(x.length / sr).toFixed(2), dog: null, dogSum: null, dogTop: null, ms: null, top: null };
        const widePath = d.path.replace(`${path.sep}clips${path.sep}`, `${path.sep}wide${path.sep}`);
        if (widePath !== d.path && fs.existsSync(widePath)) {
          const w = readWav(widePath);
          const wr = await classify(w.x, w.sr);
          row.wide = { seconds: +(w.x.length / w.sr).toFixed(2), dog: wr.dog, dogSum: wr.dogSum, dogTop: wr.dogTop, ms: wr.ms, top: wr.top.slice(0, 3).map(t => t.name) };
        }
        if (!row.wide || ppBoth) {
          const r = await classify(x, sr);
          Object.assign(row, { dog: r.dog, dogSum: r.dogSum, dogTop: r.dogTop, ms: r.ms, top: r.top.slice(0, 3).map(t => t.name) });
          ppNarrow++;
        }
        ppRows.push(row);
      } catch (e) { console.error('[playpant]', d.file, e?.message || e); }
    }
    const ppMd = playpantYamnetReport(ppRows);
    if (ppRows.length) console.log(`Dog play pant の切り出し ${ppRows.length} 本（最低 2 秒 ${ppRows.filter(r => r.wide).length} 本、塊そのまま ${ppNarrow} 本${ppBoth ? '、PLAYPANT_NARROW=1' : ''}）を YAMNet に通した: ${Math.round((Date.now() - ppT0) / 1000)} 秒`);
    // 2026-12-10（3 歩目）: FSD50K の CC0 の犬 86 本（lab-yamnet が成果物から data/fsd50k/cc0/ に置く）。本体 dogcheck.js と同じ「前を足して最低 2 秒」の塊を
    // 1 本 FSD50K_MAX_CLUSTERS 塊まで（既定 2。0 = 全部。86 本の塊 213 個を全部通すと約 5 分で 30 分の枠が苦しい）、塊が無い本は「ピーク周り」2 秒を 1 つ。
    // 種類（吠え／吠え+うなり／うなり／Dog だけ）は fsd50k-cc0-check.mjs の out/fsd50k-cc0-list.json から。ESC-50・CC0・Dog play pant の表・要点 3 行とは別（rows には混ぜない）
    const fsdRows = [];
    const fsdInputs = listData({ fsd50k: true }).filter(d => d.source === 'FSD50K-CC0');
    const fsdMax = process.env.FSD50K_MAX_CLUSTERS != null ? Math.max(0, parseInt(process.env.FSD50K_MAX_CLUSTERS, 10) || 0) : 2;
    const fsdLabels = (() => { try { return new Map(JSON.parse(fs.readFileSync(path.join(here, 'out/fsd50k-cc0-list.json'), 'utf8')).rows.map(r => [String(r.id), r.labels])); } catch { return new Map(); } })();
    const fsdT0 = Date.now();
    for (const d of fsdInputs) {
      try {
        const { x, sr } = readWav(d.path);
        const total = x.length / sr;
        const clusters = clustersFromEvents(analyzeSamples(x, sr).events, total, { minSec: 2 });
        const segs = [];
        for (const s of pickFsd50kSegments(clusters, total, { minSec: 2, maxClusters: fsdMax, peakSec: peakTimeOf(x, sr) })) {
          const seg = x.subarray(Math.floor(s.start * sr), Math.floor(s.end * sr));
          const r = await classify(seg, sr);
          segs.push({ start: +s.start.toFixed(2), end: +s.end.toFixed(2), n: s.n, how: s.how, seconds: +(seg.length / sr).toFixed(2), dog: r.dog, dogSum: r.dogSum, dogTop: r.dogTop, ms: r.ms, top: r.top.slice(0, 3).map(t => t.name) });
        }
        fsdRows.push({ id: d.id, file: d.file, category: d.category, fsdKind: fsd50kKind(fsdLabels.get(String(d.id))), seconds: +total.toFixed(2), clusters: clusters.length, segs });
      } catch (e) { console.error('[fsd50k]', d.file, e?.message || e); }
    }
    // 2026-12-15: 同じ run の features-check が残した out/fsd50k-features.json（塊ごとの 長さ・f0・cap.second）から「長い声（howl > 0）」の単位を拾い、
    // いま通した YAMNet の犬らしさ・上位クラスを添える（「遠吠え が 威嚇 に落ちる」件の C の副作用 5 単位が騒音か本物の犬かを分ける。無ければ空）
    const fsdFeat = (() => { try { return JSON.parse(fs.readFileSync(path.join(here, 'out/fsd50k-features.json'), 'utf8')).rows ?? []; } catch { return []; } })();
    const fsdMd = fsd50kYamnetReport(fsdRows, { maxClusters: fsdMax }) + howlYamnetReport(fsdFeat, fsdRows);
    if (fsdRows.length) console.log(`FSD50K の CC0 の犬 ${fsdRows.length} 本（区間 ${fsdRows.reduce((a, r) => a + r.segs.length, 0)}、1 本 ${fsdMax || '全'} 塊まで）を YAMNet に通した: ${Math.round((Date.now() - fsdT0) / 1000)} 秒`);
    const line = r => `| ${r.file} | ${r.category} | ${r.seconds}s | **${r.label}** | ${(r.dog * 100).toFixed(0)}% | ${(r.dogMean * 100).toFixed(0)}% | ${(r.dogSum * 100).toFixed(0)}% | ${clusterCell(r.clusters)} | ${clusterCell(r.clustersMin?.[3])} | ${r.top.slice(0, 3).map(t => `${t.name} ${(t.score * 100).toFixed(0)}%`).join(', ')} | ${r.ms} |`;
    summary = `### YAMNet 試作の結果（tfjs ${lab.tf}）\n\n${dogcheckMd}${thresholdReport(rows)}${clusterReport(rows)}${minSecReport(rows)}| ファイル | 種類 | 長さ | 判定 | 犬らしさ(最大) | 犬らしさ(平均) | 犬系の合計 | 塊ごと(最大) | 塊を最低 3 秒に | 上位3クラス | ms |\n|---|---|---|---|---|---|---|---|---|---|---|\n${rows.map(line).join('\n')}\n${ppMd}${fsdMd}`;
    console.log(summary);
    fs.mkdirSync(path.join(here, 'out'), { recursive: true });
    fs.writeFileSync(path.join(here, 'out/yamnet-result.json'), JSON.stringify({ tfjs: lab.tf, at: new Date().toISOString(), rows }, null, 1));
    if (ppRows.length) fs.writeFileSync(path.join(here, 'out/playpant-yamnet.json'), JSON.stringify({ tfjs: lab.tf, at: new Date().toISOString(), threshold: 0.3, rows: ppRows }, null, 1));
    if (fsdRows.length) fs.writeFileSync(path.join(here, 'out/fsd50k-yamnet.json'), JSON.stringify({ tfjs: lab.tf, at: new Date().toISOString(), threshold: 0.3, minSec: 2, maxClusters: fsdMax, rows: fsdRows }, null, 1));
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
} finally {
  await browser.close();
  server.kill();
}
