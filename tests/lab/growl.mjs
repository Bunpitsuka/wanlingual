// growl.mjs — うなり を拾う数字の下調べ（plan #13b 設計メモ 8、2026-12-04。純粋関数、tests/lab だけ）
//
// 2026-12-05: 直し案 (i)〜(iii) を本体 features.js の pitch() に入れた（sw wl-v17）。以後 pitchStrict().f0 と本体 pitch() は同じ値になるので、
// 表の「本体 f0 の貼り付き」は 0、「本体 f0 中央値」=「直した f0 中央値」になるはず（なっていなければ本体と lab がずれている）。acPeak は引き続き lab だけ。
//
// docs/accuracy.md 2026-11-27・12-02 の結論 5: 本体 features.js の pitch() は、低くてざらついた音（うなり）だと自己相関が
// lag 0 から単調に下がるだけなので、最大が探索の下端（1392〜1422 Hz）に貼り付く。直す案 (i)〜(iii) を本体に入れる前に、
// ここで同じ窓に掛けて「直すとどうなるか」と「f0 以外で うなり を拾える数字があるか」を lab-yamnet の表で見る。
//
//   pitchStrict(seg, sr) → { f0, acPeak, zero }
//     (i)  自己相関が最初に 0 を切る lag（zero）までは探さない（単調に下がるだけの音は候補が無い）
//     (ii) 局所最大（両隣より大きい）だけを候補にする
//     (iii) 候補が無い・最大が 0.3 以下なら f0 = 0（取れない）
//     acPeak = 候補の中の最大の正規化自己相関（0〜1）。周期がはっきりした声（吠え）は高く、ざらついた うなり は低いはず＝「ざらつき」の数字の候補。
//   toneOfEvents(x, sr, a) → 声 1 回ごとに、本体と同じ窓（picks の選び方を features.js から写した）で pitch()・pitchStrict() を掛けた表と、塊の要約
//   growlReport(ppRows, baseRows) → Dog play pant の種類ごと（基準 ESC-50 の吠え・参考 CC0）の表
import { pitch, centroid } from '../../app/js/features.js';

/**
 * 直す案 (i)〜(iii) の pitch()。探索範囲・正規化（重なる長さ N/(N−L)）・放物線補間・しきい値 0.3 は本体と同じ。
 * 戻り値 { f0: Hz か 0, acPeak: 候補の中の最大の自己相関（候補が無ければ 0）, zero: 最初に 0 を切った lag（切らなければ -1） }
 */
export function pitchStrict(seg, sr, { fmin = 90, fmax = 1400, thr = 0.3 } = {}) {
  const N = seg.length;
  let e = 0;
  for (let i = 0; i < N; i++) e += seg[i] * seg[i];
  if (e < 1e-6) return { f0: 0, acPeak: 0, zero: -1 };
  const minL = Math.floor(sr / fmax), maxL = Math.floor(sr / fmin);
  const ac = new Float32Array(maxL + 2);
  ac[0] = 1;
  for (let L = 1; L <= maxL + 1 && L < N; L++) {
    let s = 0;
    for (let i = 0; i < N - L; i++) s += seg[i] * seg[i + L];
    ac[L] = s / e * N / (N - L);
  }
  // (i) 最初に 0 を切る lag。maxL までに切らなければ「単調に下がるだけ」（ローパスしたノイズ・ほぼ直流）→ 取れない
  let zero = -1;
  for (let L = 1; L <= maxL; L++) if (ac[L] <= 0) { zero = L; break; }
  if (zero < 0) return { f0: 0, acPeak: 0, zero };
  // (ii) 局所最大だけ（両隣より大きい）。探索の下端 minL より前は本体と同じく見ない
  let best = 0, bl = 0;
  for (let L = Math.max(minL, zero + 1); L <= maxL; L++) {
    if (ac[L] > ac[L - 1] && ac[L] >= ac[L + 1] && ac[L] > best) { best = ac[L]; bl = L; }
  }
  // (iii) 候補が無い・弱い → 0
  if (!bl || best <= thr) return { f0: 0, acPeak: best, zero };
  const a = ac[bl - 1], b = best, c = ac[bl + 1];
  const den = a - 2 * b + c;
  const delta = den !== 0 ? 0.5 * (a - c) / den : 0;
  return { f0: sr / (bl + Math.max(-0.5, Math.min(0.5, delta))), acPeak: best, zero };
}

const median = a => { if (!a.length) return 0; const s = Array.from(a).sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * 本体 features.js の analyzeSamples() が 1 回の声の中でピッチを測る窓（picks: 最大 6 か所、ピークの半分以上の大きさのフレーム）を同じ手順で選び、
 * 本体の pitch() と pitchStrict() の両方を掛ける。a は analyzeSamples() の戻り値（events・rms を使う）。frame/hop/win は本体と同じ値。
 * 戻り値: { events: [{ start, f0, f0Strict, acPeak, cent, picks }], f0, f0Strict, acPeak, cent, stuck, stuckStrict, zeroStrict }
 *   f0 / f0Strict: 声ごとの f0（picks の中央値、取れた窓だけ）の、取れた声だけの平均（本体 feats.f0 と同じ流儀）
 *   acPeak: 声ごとの acPeak（picks の中央値）の中央値。cent: 本体と同じ窓の重心の中央値
 *   stuck: 本体の f0 が探索の下端（≥ ceilHz）に貼り付いた声の数、stuckStrict: 直した方で同じ（0 になるはず）、zeroStrict: 直した方で取れない（0）になった声の数
 */
export function toneOfEvents(x, sr, a, { frame = 1024, hop = 256, win = 2048, ceilHz = 1300 } = {}) {
  const n = x.length, rms = a.rms;
  const events = a.events.map(ev => {
    const s = Math.round(ev.start * sr / hop), e = Math.max(s + 1, s + Math.round(ev.dur * sr / hop));
    let pf = s;
    for (let f = s; f < e && f < rms.length; f++) if (rms[f] > rms[pf]) pf = f;
    const lim = rms[pf] * 0.5, picks = [];
    const step = Math.max(1, Math.floor((e - s) / 5));
    for (let f = s; f < e; f += step) if (rms[f] >= lim) picks.push(f);
    if (!picks.includes(pf)) picks.push(pf);
    const f0s = [], f0sS = [], acs = [], cents = [];
    for (const f of picks.slice(0, 6)) {
      const o = Math.max(0, Math.min(f * hop - win / 4, n - win));
      const seg = x.subarray(o, o + win);
      const p = pitch(seg, sr); if (p > 0) f0s.push(p);
      const q = pitchStrict(seg, sr); if (q.f0 > 0) f0sS.push(q.f0);
      acs.push(q.acPeak);
      cents.push(centroid(seg, sr));
    }
    return { start: +ev.start.toFixed(3), f0: Math.round(median(f0s)), f0Strict: Math.round(median(f0sS)), acPeak: +median(acs).toFixed(3), cent: Math.round(median(cents)), picks: Math.min(picks.length, 6) };
  });
  const mean = arr => arr.length ? arr.reduce((p, q) => p + q, 0) / arr.length : 0;
  const f0s = events.map(e => e.f0).filter(v => v > 0), f0sS = events.map(e => e.f0Strict).filter(v => v > 0);
  return {
    events,
    f0: Math.round(mean(f0s)), f0Strict: Math.round(mean(f0sS)),
    acPeak: events.length ? +median(events.map(e => e.acPeak)).toFixed(3) : null,
    cent: events.length ? Math.round(median(events.map(e => e.cent))) : 0,
    stuck: events.filter(e => e.f0 >= ceilHz).length,
    stuckStrict: events.filter(e => e.f0Strict >= ceilHz).length,
    zeroStrict: events.filter(e => e.f0Strict === 0).length,
  };
}

/**
 * うなり を拾う数字の表（2026-12-04）。pp は Dog play pant の切り出しの行（features-check.mjs の analyze() が tone を添えたもの）、
 * base は ESC-50・CC0 の行（基準・参考）。声 1 回ごとに並べ、種類ごとに (1) 本体の f0 が上限に貼り付いた割合、(2) 直した f0 の「取れない」割合と中央値、
 * (3) acPeak（ざらつき＝低いほどざらつく）の中央値・25–75%、(4) cent の中央値 を出す。
 * 読み方は表の下。tone が無い行（古い JSON）は数えない。
 */
export function growlReport(pp, base, { ceilHz = 1300 } = {}) {
  const withTone = r => r && r.tone && Array.isArray(r.tone.events);
  const ppT = pp.filter(withTone), baseT = base.filter(withTone);
  if (!ppT.length && !baseT.length) return { md: '', result: {} };
  const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const fi = v => v == null ? '—' : String(Math.round(v)), f2 = v => v == null ? '—' : v.toFixed(2);
  const pct = (a, b) => b ? `${a}/${b}（${Math.round(a / b * 100)}%）` : '—';
  const groups = [];
  const esc = baseT.filter(r => r.source === 'ESC-50' && r.category === 'dog');
  if (esc.length) groups.push(['（基準）ESC-50 の吠え', esc]);
  for (const cat of [...new Set(ppT.map(r => r.category))]) groups.push([cat, ppT.filter(r => r.category === cat)]);
  for (const r of baseT.filter(r => r.source === 'CC0')) groups.push([`（参考）CC0 ${r.file}`, [r]]);
  if (!groups.length) return { md: '', result: {} };
  let md = `### うなり を拾う数字（plan #13b 設計メモ 8、2026-12-04。ピッチ推定の直し (i)〜(iii) と「ざらつき」acPeak。**2026-12-05 に直しを本体 \`pitch()\` に入れた（wl-v17）**）\n\n`;
  md += `声 1 回ごとに、本体と同じ窓で 本体の \`pitch()\` と lab の \`pitchStrict()\`（最初に 0 を切るまで探さない＋局所最大だけ＋候補が無ければ 0）を掛けた。12-05 からは両方とも同じ中身なので、「本体 f0 の貼り付き」が 0 で「本体 f0 中央値」＝「直した f0 中央値」なら本体に直しが入っている。「貼り付き」は f0 ≥ ${ceilHz} Hz（探索の下端 1392〜1422 Hz に貼り付いた値）。acPeak は候補の中の最大の正規化自己相関（0〜1。周期がはっきりした吠えは高く、ざらついた うなり は低いはず）。\n\n`;
  md += `| 種類 | 本 | 声 | 本体 f0 の貼り付き | 直した f0: 取れない | 直した f0 中央値 Hz（取れた声） | 本体 f0 中央値 Hz | acPeak 中央値（25–75%） | acPeak < 0.5 | cent 中央値 Hz |\n|---|---|---|---|---|---|---|---|---|---|\n`;
  const result = {};
  for (const [name, list] of groups) {
    const ev = list.flatMap(r => r.tone.events);
    const stuck = ev.filter(e => e.f0 >= ceilHz).length, zero = ev.filter(e => e.f0Strict === 0).length;
    const f0S = ev.map(e => e.f0Strict).filter(v => v > 0), f0 = ev.map(e => e.f0).filter(v => v > 0 && v < ceilHz);
    const ac = ev.map(e => e.acPeak).filter(Number.isFinite), cents = ev.map(e => e.cent).filter(v => v > 0);
    result[name] = { clips: list.length, events: ev.length, stuck, zero, f0StrictMedian: q(f0S, 0.5), acPeakMedian: q(ac, 0.5), centMedian: q(cents, 0.5) };
    md += `| ${name} | ${list.length} | ${ev.length} | ${pct(stuck, ev.length)} | ${pct(zero, ev.length)} | ${fi(q(f0S, 0.5))} | ${fi(q(f0, 0.5))} | ${f2(q(ac, 0.5))}（${f2(q(ac, 0.25))}–${f2(q(ac, 0.75))}） | ${pct(ac.filter(v => v < 0.5).length, ac.length)} | ${fi(q(cents, 0.5))} |\n`;
  }
  md += `\n- 読み方: (1) 本体の \`pitch()\` に直しが入った 12-05 以降は、うなり の「貼り付き」が 0・本体 f0 中央値が 100〜200 Hz（12-04 の run では 133 Hz）・吠え（基準）の f0 が 12-04 以前と変わらないことの確認。(2) うなり の acPeak 中央値が吠えの 25% 点より下で、くんくん・息 とも分かれるなら、威嚇 の \`lowP\`（f0 の低さ）の代わりに「ざらつき」が候補になる。cent の低さが同じ向きなら 2 本目の数字。(3) どちらも吠えと重なるなら、うなり はルールでは拾わず kNN（飼い主が教えた声）に任せる。\n`;
  md += `- 注意: うなり の多くは本体の検出器が拾えない小さい声（−39 dBFS 中央値）なので、ここに出る声は拾えた本（うなり 16/20）だけ。遊びの うなり なので 威嚇 の正解ではない。\n`;
  return { md: md + '\n', result };
}
