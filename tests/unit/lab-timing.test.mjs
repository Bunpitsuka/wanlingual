// lab-yamnet の run 時間の内訳 tests/lab/timing.mjs の単体テスト（2027-01-01）。ネット不要。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fmtDur, addStep, timingReport, LIMIT_MIN, WARN_MIN } from '../lab/timing.mjs';

const ROOT = new URL('../../', import.meta.url).pathname;
const SCRIPT = path.join(ROOT, 'tests/lab/timing.mjs');

test('fmtDur: 分:秒、1 時間を超えたら 時:分:秒', () => {
  assert.equal(fmtDur(0), '0:00');
  assert.equal(fmtDur(59.6), '1:00');
  assert.equal(fmtDur(991), '16:31');
  assert.equal(fmtDur(1334), '22:14');
  assert.equal(fmtDur(3725), '1:02:05');
  assert.equal(fmtDur(-3), '0:00');
});

test('addStep: 無ければ start を作り、step を積む（元は壊さない）', () => {
  const r1 = addStep(null, { label: '取得', sec: 231 }, 1000);
  assert.equal(r1.start, 1000);
  assert.deepEqual(r1.steps, [{ label: '取得', sec: 231, ok: true }]);
  const r2 = addStep(r1, { label: 'YAMNet', sec: 991, ok: false }, 2000);
  assert.equal(r2.start, 1000, 'start は 1 つ目のまま');
  assert.equal(r2.steps.length, 2);
  assert.equal(r1.steps.length, 1, '元の配列は増えない');
  assert.equal(r2.steps[1].ok, false);
});

test('timingReport: 12-30 の run（22 分 14 秒）の形＝大きい順・割合・その他・枠の割合。30 分以内なら ⚠ 無し', () => {
  // 12-30 の run 52812753803 の step の秒（npm ci 0・playwright 22・取得 231・playpant 10・fsd 1・一覧 0・検出 71・SRI 0・YAMNet 991・要点 0）、合計 1334 秒
  const start = 1_000_000;
  let rec = null;
  for (const [label, sec] of [['npm ci', 0.4], ['Chromium', 22], ['取得', 231], ['Dog play pant', 10], ['FSD50K', 1], ['検出', 71], ['SRI', 0.3], ['YAMNet', 991], ['要点', 0.2]]) {
    rec = addStep(rec, { label, sec }, start);
  }
  const { md, line, total, other, warn } = timingReport(rec, { now: start + 1334 * 1000 });
  assert.equal(Math.round(total), 1334);
  assert.ok(Math.abs(other - (1334 - 1326.9)) < 0.01, 'その他 ＝ 合計 − 包んだ step の和');
  assert.equal(warn, false);
  assert.ok(line.startsWith('run の内訳: 合計 22:14（枠 40 分の 56%）＝ YAMNet 16:31（74%）・取得 3:51（17%）・検出 1:11（5%）・Chromium 0:22（2%）・'), line);
  assert.ok(line.endsWith('・その他 0:09'), 'その他 0:09 ＝ 包んでいない 7.1 秒 ＋ 10 秒未満かつ 2% 未満の step（npm ci・FSD50K・SRI・要点 1.9 秒）: ' + line);
  assert.ok(line.includes('Dog play pant 0:10（1%）'), '10 秒ちょうどは「その他」にまとめない: ' + line);
  assert.ok(!line.includes('失敗'));
  assert.ok(md.includes('| YAMNet | 16:31 | 74% |'), md);
  assert.ok(md.includes('| その他（包んでいない step・待ち） | 0:07 | 1% |'), md);
  assert.ok(md.startsWith('### run 時間の内訳'));
  assert.ok(!md.includes('**合計が'));
});

test('timingReport: 30 分を超えたら ⚠ と太字、失敗した step には ✗。記録が無ければ空', () => {
  const start = 0;
  let rec = addStep(null, { label: '取得', sec: 600 }, start);
  rec = addStep(rec, { label: 'YAMNet', sec: 1300, ok: false }, start);
  const { md, line, warn } = timingReport(rec, { now: 1900 * 1000 });
  assert.equal(warn, true);
  assert.ok(line.startsWith('⚠ run の内訳: 合計 31:40（枠 40 分の 79%）＝ ✗YAMNet 21:40（68%）・取得 10:00（32%）'), line);
  assert.ok(line.endsWith('。失敗: YAMNet'), line);
  assert.ok(md.includes('**合計が 30 分を超えた**（枠 40 分）'));
  assert.ok(md.includes('| ✗ YAMNet | 21:40 | 68% |'));
  assert.deepEqual(timingReport(null), { md: '', line: '', total: 0, other: 0, warn: false });
  assert.equal(timingReport({ start: 1, steps: [] }).md, '');
});

test('定数: LIMIT_MIN は lab-yamnet.yml の timeout-minutes と同じ、WARN_MIN はその手前', () => {
  const yml = readFileSync(path.join(ROOT, '.github/workflows/lab-yamnet.yml'), 'utf8');
  const m = yml.match(/timeout-minutes:\s*(\d+)/);
  assert.ok(m, 'timeout-minutes がある');
  assert.equal(Number(m[1]), LIMIT_MIN);
  assert.ok(WARN_MIN < LIMIT_MIN);
});

test('lab-yamnet.yml: node tests/lab/*.mjs の step は timing.mjs run で包まれ、最後に report がある', () => {
  const yml = readFileSync(path.join(ROOT, '.github/workflows/lab-yamnet.yml'), 'utf8');
  const bare = yml.split('\n').filter(l => /^\s*run:\s*node tests\/lab\/(?!timing\.mjs)/.test(l));
  assert.deepEqual(bare, [], '包んでいない node tests/lab/*.mjs の run: が無い');
  const wrapped = yml.match(/timing\.mjs run [^\n]+ -- /g) || [];
  assert.ok(wrapped.length >= 8, `包んだ step が 8 以上（${wrapped.length}）`);
  assert.ok(/run:\s*node tests\/lab\/timing\.mjs report/.test(yml), 'report の step がある');
  const labels = wrapped.map(s => s.replace(/^timing\.mjs run /, '').replace(/ -- $/, ''));
  assert.equal(new Set(labels).size, labels.length, 'ラベルが重複しない: ' + labels.join(','));
});

test('CLI: run は子の終了コードをそのまま返し out/timing.json に積む、report は 1 行と表を出す', () => {
  // out/timing.json は tests/lab/out/ 固定なので、別の作業コピーで動かさずに、その場のファイルを退避して試す
  const outDir = path.join(ROOT, 'tests/lab/out');
  const file = path.join(outDir, 'timing.json');
  const backup = existsSync(file) ? readFileSync(file, 'utf8') : null;
  try {
    rmSync(file, { force: true });
    const ok = spawnSync(process.execPath, [SCRIPT, 'run', 'ひとつ', '--', process.execPath, '-e', 'process.exit(0)'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\[timing\] ひとつ: 0:0\d/);
    const ng = spawnSync(process.execPath, [SCRIPT, 'run', 'ふたつ', '--', process.execPath, '-e', 'process.exit(3)'], { encoding: 'utf8' });
    assert.equal(ng.status, 3, '子の終了コード 3 がそのまま');
    assert.match(ng.stdout, /終了コード 3/);
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(rec.steps.length, 2);
    assert.deepEqual(rec.steps.map(s => [s.label, s.ok]), [['ひとつ', true], ['ふたつ', false]]);
    const noArgs = spawnSync(process.execPath, [SCRIPT, 'run', 'みっつ'], { encoding: 'utf8' });
    assert.equal(noArgs.status, 2, 'コマンドが無ければ使い方を出して 2');
    const tmp = mkdtempSync(path.join(tmpdir(), 'wl-timing-'));
    const summary = path.join(tmp, 'summary.md');
    const rep = spawnSync(process.execPath, [SCRIPT, 'report'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_ACTIONS: '1' } });
    assert.equal(rep.status, 0, rep.stderr);
    assert.match(rep.stdout, /::notice title=run 時間::run の内訳: 合計 0:0\d（枠 40 分の 0%）＝ /);
    assert.match(rep.stdout, /失敗: ふたつ/);
    const md = readFileSync(summary, 'utf8');
    assert.ok(md.startsWith('### run 時間の内訳'));
    assert.ok(md.includes('| ✗ ふたつ |'));
    rmSync(tmp, { recursive: true, force: true });
    rmSync(file, { force: true });
    const none = spawnSync(process.execPath, [SCRIPT, 'report'], { encoding: 'utf8' });
    assert.equal(none.status, 0);
    assert.match(none.stdout, /内訳は出さない/);
  } finally {
    if (backup != null) { mkdirSync(outDir, { recursive: true }); writeFileSync(file, backup); }
    else rmSync(file, { force: true });
  }
});
