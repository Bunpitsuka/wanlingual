// 「遠吠え が 威嚇 に落ちる」件の直し案を机上で数える tests/lab/howlrule.mjs の単体テスト（plan #13b 設計メモ 5 の続き、2026-12-14）。fixtures と合成音だけ、ネット不要。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSamples } from '../../app/js/features.js';
import { rules, top, CAT } from '../../app/js/classify.js';
import { readWav } from '../lab/wav.mjs';
import { secondStage } from '../lab/thrcap.mjs';
import { HOWL, VARIANTS, howlTerm, rulesVariant, compareTop, unitsOf, howlRuleReport, howlYamnetReport } from '../lab/howlrule.mjs';

const SR = 48000;
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
/** 遠吠え: 塊いっぱいに 1 声が続く（lab-thrcap.test.mjs の howl() と同じ。本体は 0 回 → 2 段目で 1 回） */
function howl({ sec = 1.6, amp = 0.3, hz = 400, seed = 2 } = {}) {
  const r = rng(seed), total = Math.round(sec * SR), x = new Float32Array(total);
  for (let i = 0; i < total; i++) x[i] = amp * (0.8 + 0.2 * Math.sin(2 * Math.PI * 0.7 * i / SR)) * Math.sin(2 * Math.PI * hz * i / SR) + 0.002 * r();
  return x;
}
const fx = f => readWav(new URL(`../fixtures/${f}.wav`, import.meta.url).pathname);
const close = (a, b) => Object.keys(a).every(k => Math.abs(a[k] - b[k]) < 1e-12);

test('howlTerm: ふつうの吠え（fixtures・合成の連吠え）では 0、塊いっぱいの遠吠えでは 1、f0 が取れていなければ 0', () => {
  for (const f of ['bark4', 'mic10s']) {
    const { x, sr } = fx(f);
    assert.equal(howlTerm(analyzeSamples(x, sr).feats), 0, `${f} は 0`);
  }
  const a = analyzeSamples(howl(), SR, { secondStage: true });
  assert.ok(a.feats.n >= 1 && a.feats.dur >= HOWL.to, `2 段目で 1 回の長い声（${a.feats.n} 回・${a.feats.dur.toFixed(2)} 秒）`);
  assert.equal(howlTerm(a.feats), 1);
  assert.equal(howlTerm({ ...a.feats, f0: 0 }), 0, 'f0 が取れていなければ 0');
  assert.ok(Math.abs(howlTerm({ n: 1, dur: 1.1, f0: 300, cent: 1000, gap: 0, gapCv: 1 }) - 0.5) < 1e-9, '0.8 秒で 0、1.4 秒で 1 の直線');
  assert.equal(howlTerm({ n: 1, dur: 0.8, f0: 300, cent: 1000, gap: 0, gapCv: 1 }), 0);
});

test('rulesVariant: howl = 0 の特徴量では A・B・C とも本体 rules() とまったく同じ数字（吠えの判定は動かない）', () => {
  const feats = ['bark4', 'mic10s'].map(f => { const { x, sr } = fx(f); return analyzeSamples(x, sr).feats; });
  // 本物の分布に寄せた乱数の塊（1 回 0.08〜0.7 秒、f0 0 か 150〜1300 Hz）
  const r = rng(7);
  for (let i = 0; i < 2000; i++) {
    const n = 1 + Math.floor((r() + 0.5) * 8);
    feats.push({ n, dur: 0.08 + (r() + 0.5) * 0.62, gap: n >= 2 ? 0.1 + (r() + 0.5) * 1.5 : 0, f0: r() > 0.3 ? 0 : 150 + (r() + 0.5) * 1150, cent: 500 + (r() + 0.5) * 3000, gapCv: n >= 3 ? (r() + 0.5) * 1.2 : 1 });
  }
  for (const f of feats) {
    assert.equal(howlTerm(f), 0);
    const base = rules(f);
    for (const v of Object.values(VARIANTS)) assert.ok(close(rulesVariant(f, v), base), `${v.key} は howl = 0 なら本体と同じ`);
  }
});

test('合成の遠吠え（400 Hz・1.6 秒）: いまは 威嚇、A・B・C では さみしい。こもった遠吠え（cent 600）は B だけでは 威嚇 のまま（dark が残る）', () => {
  const f = analyzeSamples(howl(), SR, { secondStage: true }).feats;
  const c = compareTop(f);
  assert.equal(c.howl, 1);
  assert.equal(c.base.k, 'threat', `いまの 1 位は 威嚇（${CAT[c.base.k].label}）`);
  for (const k of ['A', 'B', 'C', 'C′']) assert.equal(c[k].k, 'lonely', `${k} は さみしい`);
  assert.ok(close(rulesVariant(f, VARIANTS['C′']), rulesVariant(f, VARIANTS.C)), '1.4 秒以上の声では C′ は C と同じ数字');
  const b = rulesVariant(f, VARIANTS.B), base = rules(f);
  assert.ok(b.threat < base.threat, 'B で 威嚇 は下がる');
  assert.ok(Math.abs(Object.values(b).reduce((a, v) => a + v, 0) - 1) < 1e-9, '合計 1');
  // こもった長い声（cent 600 → dark 1）: いまは 威嚇、B は lowP が消えても dark 0.25 + longD 0.3 で 威嚇 のまま、A・C は さみしい
  const dark = { n: 1, dur: 1.5, gap: 0, gapCv: 1, f0: 300, cent: 600 };
  const d = compareTop(dark);
  assert.equal(top(rules(dark)).k, 'threat');
  assert.equal(d.B.k, 'threat', 'B だけでは 威嚇 のまま');
  assert.equal(d.A.k, 'lonely');
  assert.equal(d.C.k, 'lonely');
  // 少し明るい長い声（cent 1200）: いまは 威嚇、B でも さみしい
  const mid = { ...dark, cent: 1200 };
  assert.equal(top(rules(mid)).k, 'threat');
  assert.equal(compareTop(mid).B.k, 'lonely');
});

test('unitsOf / howlRuleReport: 本体で拾えた塊と 2 段目で拾えた塊を単位にして、種類ごとの「1 位が変わる数」と長い声の一覧を出す', () => {
  const h = secondStage(howl(), SR);
  assert.ok(h.second && h.second.gapCv === 1 && h.second.gap === 0, 'second に gap・gapCv が付く（1 回の声）');
  const barkC = { n: 4, dur: 0.15, gap: 0.3, gapCv: 0.2, f0: 600, cent: 1800, cap: { n: 4, n2: 4, second: null } };
  const zeroC = { n: 0, dur: 0, gap: null, gapCv: 1, f0: 0, cent: 0, cap: { n: 0, n2: 0, second: null } };
  const howlC = { n: 0, dur: 0, gap: null, gapCv: 1, f0: 0, cent: 0, cap: h };
  const rows = [
    { file: 'd1.wav', category: 'dog', source: 'ESC-50', n: 4, clusterDrops: [barkC, zeroC] },
    { file: 'd2.wav', category: 'dog', source: 'ESC-50', n: 0, clusterDrops: [howlC] },
    { file: 'c1.wav', category: 'cat', source: 'ESC-50', n: 2, clusterDrops: [{ ...barkC, n: 1, dur: 0.5, gap: null, f0: 700 }] },
  ];
  const fsd = [{ id: '220105', fsdKind: '吠え', source: 'FSD50K-CC0', n: 0, dur: 0, gap: 0, gapCv: 1, f0: 0, cent: 0, cap: h, clusterDrops: [howlC] }];
  const us = unitsOf(rows.slice(0, 2));
  assert.equal(us.length, 2, '0 回で 2 段目でも拾えない塊は数えない');
  assert.deepEqual(us.map(u => u.stage), ['本体', '2 段目']);
  assert.equal(us[1].f.dur, h.second.dur);
  const md = howlRuleReport(rows, [], fsd);
  assert.match(md, /遠吠え が 威嚇 に落ちる/);
  assert.match(md, /\| ESC-50 吠え（塊） \| 2 \| 1 \| \*\*1\*\*（威嚇→さみしい 1） \| \*\*1\*\*（威嚇→さみしい 1） \| \*\*1\*\*（威嚇→さみしい 1） \|/, 'A・B・C で遠吠えの塊 1 つが 威嚇→さみしい');
  assert.match(md, /\| ESC-50 犬以外 8 クラス（塊） \| 1 \| 0 \| 0 \| 0 \| 0 \|/, '0.5 秒の猫は長い声ではない');
  assert.match(md, /\| FSD50K CC0 吠え（塊） \| 1 \| 1 \|/);
  assert.match(md, /\| FSD50K CC0 全部（ファイル全体） \| 1 \| 1 \|/);
  assert.match(md, /\| 音 \| 判定の出る単位 \| 長い声（howl > 0） \| A で 1 位が変わる \| B で 1 位が変わる \| C で 1 位が変わる \| C′ で 1 位が変わる \|/, 'C′ の列が並ぶ');
  assert.match(md, /長い声（howl > 0）の単位の一覧/);
  assert.match(md, /\| ESC-50 吠え（塊） \| d2\.wav#1 \| 2 段目 \| 1 \| \d+ \| \d+ \| \d+ \| 1 \| 威嚇 \d+% \| \*\*さみしい \d+%\*\* \| \*\*さみしい \d+%\*\* \| \*\*さみしい \d+%\*\* \|/);
  assert.equal(howlRuleReport([], [], []), '', '行が無ければ空');
});

test("C′（howl の始まりを 1.0 秒に）: 0.8〜1.0 秒の声では howl = 0 で本体と同じ、1.0〜1.4 秒では C より小さい howl、1.4 秒以上は C と同じ", () => {
  const base = { n: 1, gap: 0, gapCv: 1, f0: 160, cent: 900 };
  const at = dur => ({ ...base, dur });
  assert.equal(howlTerm(at(0.975), { from: HOWL.fromLate }), 0, '975 ms は C′ では長い声ではない');
  assert.ok(howlTerm(at(0.975)) > 0, '975 ms は C では長い声');
  assert.ok(close(rulesVariant(at(0.975), VARIANTS['C′']), rules(at(0.975))), 'C′ は 975 ms の声を動かさない');
  assert.ok(Math.abs(howlTerm(at(1.2), { from: HOWL.fromLate }) - 0.5) < 1e-9, '1.0 秒で 0、1.4 秒で 1 の直線');
  assert.ok(howlTerm(at(1.2), { from: HOWL.fromLate }) < howlTerm(at(1.2)), '1.2 秒では C′ の howl の方が小さい');
  assert.ok(close(rulesVariant(at(2.0), VARIANTS['C′']), rulesVariant(at(2.0), VARIANTS.C)), '2 秒の声は C と同じ');
  const c = compareTop(at(2.0));
  assert.equal(c.base.k, 'threat');
  assert.equal(c['C′'].k, 'lonely');
});

test('howlYamnetReport: FSD50K の長い声の単位に、同じ番号の塊（塊の単位）か犬らしさ最大の区間（ファイル全体）の YAMNet の結果を添える', () => {
  const h = secondStage(howl(), SR);
  const howlC = { n: 0, dur: 0, gap: null, gapCv: 1, f0: 0, cent: 0, cap: h };
  const longC = { n: 1, dur: 2.0, gap: null, gapCv: 1, f0: 128, cent: 1100, cap: { n: 1, n2: 1, second: null } };
  const barkC = { n: 4, dur: 0.15, gap: 0.3, gapCv: 0.2, f0: 600, cent: 1800, cap: { n: 4, n2: 4, second: null } };
  const feat = [
    { id: '220105', fsdKind: '吠え', n: 0, dur: 0, gap: 0, gapCv: 1, f0: 0, cent: 0, cap: h, clusterDrops: [howlC] },
    { id: '359120', fsdKind: '吠え', n: 1, dur: 2.0, gap: 0, gapCv: 1, f0: 128, cent: 1100, cap: { n: 1, n2: 1, second: null }, clusterDrops: [barkC, longC] },
    { id: '1', fsdKind: 'うなり', n: 4, dur: 0.15, gap: 0.3, gapCv: 0.2, f0: 600, cent: 1800, cap: { n: 4, n2: 4, second: null }, clusterDrops: [barkC] },
  ];
  const yam = [
    { id: '220105', fsdKind: '吠え', segs: [{ start: 0, end: 2.2, n: 1, how: '塊', dog: 0.88, top: ['Howl', 'Dog', 'Animal'] }] },
    { id: '359120', fsdKind: '吠え', segs: [{ start: 0, end: 2, n: 4, how: '塊', dog: 0.9, top: ['Bark'] }, { start: 2, end: 5, n: 1, how: '塊', dog: 0.12, top: ['Vehicle', 'Engine'] }] },
    { id: '1', fsdKind: 'うなり', segs: [{ start: 0, end: 2, n: 4, how: '塊', dog: 0.7, top: ['Growling'] }] },
  ];
  const md = howlYamnetReport(feat, yam);
  assert.match(md, /長い声（howl > 0）の単位を YAMNet で見る/);
  assert.match(md, /\| 吠え \| 220105#1 \| 塊 \| 2 段目 \| 1 \| \d+ \| \d+ \| \d+ \| 1 \| 威嚇 \d+% \| \*\*さみしい \d+%\*\* \| \*\*さみしい \d+%\*\* \| \*\*犬\*\* 88% \| Howl／Dog \| 塊 0–2.2s \|/, '2 段目の遠吠えの塊に 1 番目の塊の YAMNet');
  assert.match(md, /\| 吠え \| 359120#2 \| 塊 \| 本体 \| 1 \| 2000 \| 128 \| 1100 \| 1 \| 威嚇 \d+% \| \*\*さみしい \d+%\*\* \| \*\*さみしい \d+%\*\* \| 犬以外 12% \| Vehicle／Engine \| 塊 2–5s \|/, '2 番目の塊には 2 番目の区間');
  assert.match(md, /\| 吠え \| 359120 \| ファイル全体 \| 本体 \| 1 \| 2000 \| [^|]+\| [^|]+\| 1 \| [^|]+\| [^|]+\| [^|]+\| \*\*犬\*\* 90% \| Bark \|/, 'ファイル全体の単位には犬らしさ最大の区間');
  assert.doesNotMatch(md, /\| うなり \| 1/, '長くない声は出ない');
  assert.match(md, /C で 1 位が変わる 4 単位のうち YAMNet の結果がある 4 単位は 「犬」3・犬以外 1/);
  assert.equal(howlYamnetReport(feat, []), '');
  assert.equal(howlYamnetReport([], yam), '');
});
