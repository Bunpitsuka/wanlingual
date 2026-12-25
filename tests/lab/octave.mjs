// octave.mjs — 声 1 回の f0 の「オクターブ飛び」の直し候補を机上で当てて副作用を数える（plan #13b 設計メモ 8 の 12-24、2026-12-25。純粋関数、tests/lab だけ。本体は触っていない）
//
// docs/accuracy.md 2026-12-24: 本体 features.js の `events[].f0` は、1 回の声の中の最大 6 か所（picks）の `pitch()` の中央値。
// pick 同士が 1/2・2 倍（オクターブ）に割れると、中央値（偶数個なら真ん中 2 値の平均）が 184 と 686 の平均 435 のように「どちらでもない数字」になり、
// サンプリング周波数（44.1 ↔ 48 kHz）程度の揺れで 435 → 184 Hz と半分に飛ぶ（ESC-50 の吠えの塊 70 中 2 で 遊ぼう → 威嚇）。
// 直す候補は 3 つ。判定の数字（f0 → lowP / highP）が動くので、本体に入れる前に ESC-50 の塊 72・Dog play pant・FSD50K で
// (1) 44.1 kHz の 1 位がいくつ変わるか（副作用）、(2) 44.1 ↔ 48 kHz で 1 位が変わる塊が 6 → いくつになるか（狙い）を数える。
//
//   A  : picks をオクターブでそろえてから中央値。1/2・2 倍の関係にある pick は「多数派の高さ」に寄せる（同数なら高い方）。オクターブの関係に無い pick はそのまま
//   A′ : 同じく そろえるが、いつも「いちばん高い pick の高さ」に寄せる
//   B  : 有効な pick が偶数個のとき、真ん中 2 値の平均ではなく大きい方（2 値の平均は意味のない数字になるので）
//   C  : `pitch()` の中で「最大の局所最大」ではなく「best × 0.9 以上の候補のうち最も短い lag」を取る（サブハーモニクス対策の定石。pick ごとに効く）
//   D  : （2026-12-26、最小版）有効な pick が偶数個で、真ん中 2 値がオクターブの関係（log2 の差が整数 ± 0.15）のときだけ大きい方。それ以外は いま のまま
//   D′ : （2026-12-26）同じく偶数個で、真ん中 2 値が「おおむね 1 オクターブ以上離れている」（比 ≥ 2^(1−0.15) ≒ 1.8 倍）ときだけ大きい方。
//        12-24 の [833 221 223 689] の真ん中 2 値 223・689 は 3.09 倍＝1 オクターブと 2 オクターブの間で D の「関係」には入らない（D では直らない）ので、こちらも数える
//
//   alignOctaves(f0s, { prefer })      → そろえた配列（A は 'majority'、A′ は 'high'）
//   medianHigh(a)                     → 偶数個なら大きい方の中央値（B）
//   medianOctaveAware(a, { mode })    → 偶数個で真ん中 2 値が 'octave'（D）／'far'（D′）のときだけ大きい方、それ以外は普通の中央値
//   pitchPair(seg, sr, { ratio })     → { base, short } 自己相関 1 回で、本体 pitch() と同じ値（base）と C の値（short）の両方
//   pitchShortLag(seg, sr, { ratio }) → C の pitch()（探索範囲・正規化・0 を切るまで探さない・局所最大・0.3 のしきい値・放物線補間は本体と同じ）＝ pitchPair().short
//   eventF0Variants(f0s, f0sC)        → { base, A, 'A′', B, C } 声 1 回の f0（f0s は本体 pitch() の有効な pick、f0sC は pitchShortLag() の有効な pick）
//   octaveOfCluster(x, sr, opts)      → 塊 1 つに本体と同じ analyzeSamples() を掛け、声ごとの picks を同じ手順で選び直して各案の f0 と、f0 だけ差し替えた rules() の 1 位
//   octaveCompare(x, sr, opts)        → { at: 元の sr, up: もう一方の sr（44.1 なら 48、48 なら 44.1）に resample.mjs で変えたもの, to }
//   octaveReport(groups)              → Markdown（案ごとに「元の sr で 1 位が base から変わる塊」「f0 中央値」「sr を変えて 1 位が変わる塊（うち接戦以外）」と、1 位が動いた塊の一覧）
import { analyzeSamples } from '../../app/js/features.js';
import { rules, top, CAT } from '../../app/js/classify.js';
import { resample } from './resample.mjs';

export const VARIANTS = ['base', 'A', 'A′', 'B', 'C', 'D', 'D′'];
export const VARIANT_LABEL = { base: 'いま（中央値）', A: 'A: オクターブをそろえる（多数派）', 'A′': 'A′: オクターブをそろえる（高い方）', B: 'B: 偶数個なら大きい方', C: 'C: 最短 lag（best × 0.9 以上）', D: 'D: 偶数個で真ん中 2 値がオクターブの関係なら大きい方', 'D′': 'D′: 偶数個で真ん中 2 値が 1.8 倍以上離れていれば大きい方' };
export const OCTAVE_TOL = 0.15;   // log2 の差がこの範囲なら「オクターブの関係」とみなす（2 倍 ± 11%）
export const CLOSE_MARGIN = 0.02; // 1 位と 2 位の差がこれ以下なら「接戦」（画面の自信「低め」の帯）

const median = a => { if (!a.length) return 0; const s = Array.from(a).sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = a => a.length ? a.reduce((p, q) => p + q, 0) / a.length : 0;

/** B: 偶数個なら真ん中 2 値の「大きい方」。奇数個は普通の中央値。空なら 0 */
export function medianHigh(a) {
  if (!a.length) return 0;
  const s = Array.from(a).sort((p, q) => p - q);
  return s[s.length >> 1];
}

/**
 * D / D′: 偶数個のときだけ真ん中 2 値（lo ≤ hi）を見て、平均が「どちらでもない数字」になる形なら大きい方 hi を取る。それ以外（奇数個、2 値が近い）は普通の中央値＝本体と同じ。
 * mode 'octave'（D）: log2(hi / lo) が 1 以上の整数 ± tol（1/2・1/4 …の関係）。mode 'far'（D′）: log2(hi / lo) ≥ 1 − tol（おおむね 1 オクターブ以上離れている。整数でなくてもよい）。
 * 12-24 の実例: [686 184] は log2 = 1.90 で D・D′ とも 686、[833 221 223 689] の真ん中 223・689 は log2 = 1.63 で D は平均 456 のまま・D′ は 689。
 */
export function medianOctaveAware(a, { tol = OCTAVE_TOL, mode = 'octave' } = {}) {
  if (!a.length) return 0;
  const s = Array.from(a).sort((p, q) => p - q), m = s.length >> 1;
  if (s.length % 2) return s[m];
  const lo = s[m - 1], hi = s[m];
  if (lo <= 0) return hi;
  const l = Math.log2(hi / lo), k = Math.round(l);
  const take = mode === 'far' ? l >= 1 - tol : (k >= 1 && Math.abs(l - k) <= tol);
  return take ? hi : (lo + hi) / 2;
}

/**
 * A / A′: pick 同士がオクターブ（1/2・2 倍・4 倍 …）の関係なら同じ高さに寄せる。
 * いちばん高い pick を基準に、各 pick の k = round(log2(max / f)) が tol 以内なら「k オクターブ下の仲間」、外れていればオクターブの関係に無い pick（そのまま）。
 * prefer 'majority': 仲間がいちばん多い k の高さに全部寄せる（同数なら小さい k ＝ 高い方）。prefer 'high': k = 0（いちばん高い pick の高さ）に寄せる。
 * 有効な pick が 1 つ以下ならそのまま。
 */
export function alignOctaves(f0s, { tol = OCTAVE_TOL, prefer = 'majority' } = {}) {
  const v = Array.from(f0s).filter(f => f > 0);
  if (v.length < 2) return v;
  const max = Math.max(...v);
  const ks = v.map(f => { const l = Math.log2(max / f), k = Math.round(l); return Math.abs(l - k) <= tol ? k : null; });
  const count = new Map();
  for (const k of ks) if (k != null) count.set(k, (count.get(k) || 0) + 1);
  let target = 0;
  if (prefer === 'majority') {
    let best = -1;
    for (const [k, c] of [...count.entries()].sort((p, q) => p[0] - q[0])) if (c > best) { best = c; target = k; }
  }
  return v.map((f, i) => ks[i] == null ? f : f * 2 ** (ks[i] - target));
}

/**
 * 本体 pitch() と同じ手順（重なりで正規化した自己相関、最初に 0 を切る lag までは探さない、局所最大だけ、best ≤ 0.3 なら 0、放物線補間）を 1 回だけ回して、
 * base（「最大の局所最大」＝本体 pitch() と同じ値）と short（C: 「best × ratio 以上の局所最大のうち最も短い lag」＝最も高い f0）の両方を返す。
 * 自己相関（1 pick に 2048 点 × 460 ラグ）が重いので、lab-yamnet の run では 2 回回さずこれで 1 回にする（2026-12-25 の run で features-check が 24 → 106 秒になったため）。
 */
export function pitchPair(seg, sr, { ratio = 0.9 } = {}) {
  const N = seg.length;
  let e = 0;
  for (let i = 0; i < N; i++) e += seg[i] * seg[i];
  if (e < 1e-6) return { base: 0, short: 0 };
  const minL = Math.floor(sr / 1400), maxL = Math.floor(sr / 90);
  const ac = new Float32Array(maxL + 2);
  ac[0] = 1;
  for (let L = 1; L <= maxL + 1 && L < N; L++) {
    let s = 0;
    for (let i = 0; i < N - L; i++) s += seg[i] * seg[i + L];
    ac[L] = s / e * N / (N - L);
  }
  let zero = -1;
  for (let L = 1; L <= maxL; L++) if (ac[L] <= 0) { zero = L; break; }
  if (zero < 0) return { base: 0, short: 0 };
  const cands = [];
  let best = 0, bl = 0;
  for (let L = Math.max(minL, zero + 1); L <= maxL; L++) {
    if (ac[L] > ac[L - 1] && ac[L] >= ac[L + 1]) { cands.push(L); if (ac[L] > best) { best = ac[L]; bl = L; } }
  }
  if (!bl || best <= 0.3) return { base: 0, short: 0 };
  const at = L => { const a = ac[L - 1], b = ac[L], c = ac[L + 1]; const den = a - 2 * b + c; const delta = den !== 0 ? 0.5 * (a - c) / den : 0; return sr / (L + Math.max(-0.5, Math.min(0.5, delta))); };
  const sl = cands.find(L => ac[L] >= best * ratio); // cands は lag の昇順なので最初に見つかるものが最短
  return { base: at(bl), short: at(sl) };
}

/** C の pitch()。本体 pitch() と同じ手順で「best × ratio 以上の局所最大のうち最も短い lag」を取る（pitchPair().short） */
export function pitchShortLag(seg, sr, opts = {}) { return pitchPair(seg, sr, opts).short; }

/** 声 1 回の f0 を各案で。f0s は本体 pitch() の有効な pick（> 0）、f0sC は pitchShortLag() の有効な pick。base は本体と同じ中央値 */
export function eventF0Variants(f0s, f0sC) {
  const v = Array.from(f0s).filter(f => f > 0), c = Array.from(f0sC ?? []).filter(f => f > 0);
  return { base: median(v), A: median(alignOctaves(v, { prefer: 'majority' })), 'A′': median(alignOctaves(v, { prefer: 'high' })), B: medianHigh(v), C: median(c), D: medianOctaveAware(v, { mode: 'octave' }), 'D′': medianOctaveAware(v, { mode: 'far' }) };
}

/**
 * 塊 1 つ（x, sr）に本体と同じ analyzeSamples(x, sr, opts) を掛け、声ごとの picks を本体と同じ手順（features.js から写した。growl.mjs の toneOfEvents と同じ）で選び直して、
 * 各案の 声の f0 → 塊の f0（取れた声の平均＝本体 feats.f0 と同じ流儀）→ f0 だけ差し替えた rules() の 1 位・% を出す。
 * 戻り値: { n, events: [{ picks: [Hz…], picksC: [Hz…], f0: {案: Hz} }], f0: {案: Hz}, top: {案: k}, topP: {案: 0〜1}, margin: {案: 1 位 − 2 位}, feats }
 */
export function octaveOfCluster(x, sr, opts = {}, { frame = 1024, hop = 256, win = 2048 } = {}) {
  const a = analyzeSamples(x, sr, opts);
  const n = x.length, rms = a.rms;
  const events = a.events.map(ev => {
    const s = Math.round(ev.start * sr / hop), e = Math.max(s + 1, s + Math.round(ev.dur * sr / hop));
    let pf = s;
    for (let f = s; f < e && f < rms.length; f++) if (rms[f] > rms[pf]) pf = f;
    const lim = rms[pf] * 0.5, picks = [];
    const step = Math.max(1, Math.floor((e - s) / 5));
    for (let f = s; f < e; f += step) if (rms[f] >= lim) picks.push(f);
    if (!picks.includes(pf)) picks.push(pf);
    const f0s = [], f0sC = [];
    for (const f of picks.slice(0, 6)) {
      const o = Math.max(0, Math.min(f * hop - win / 4, n - win));
      const seg = x.subarray(o, o + win);
      const { base, short } = pitchPair(seg, sr); // base は本体 pitch() と同じ値（単体テストで events[].f0 と 0.1 Hz 以内に固定）
      if (base > 0) f0s.push(base);
      if (short > 0) f0sC.push(short);
    }
    return { picks: f0s.map(v => Math.round(v)), picksC: f0sC.map(v => Math.round(v)), f0: eventF0Variants(f0s, f0sC) };
  });
  const f0 = {}, topK = {}, topP = {}, margin = {};
  for (const v of VARIANTS) {
    f0[v] = mean(events.map(e => e.f0[v]).filter(h => h > 0));
    if (a.feats.n) {
      const r = rules({ ...a.feats, f0: f0[v] });
      const sorted = Object.values(r).sort((p, q) => q - p);
      topK[v] = top(r).k; topP[v] = sorted[0]; margin[v] = sorted[0] - sorted[1];
    } else { topK[v] = null; topP[v] = null; margin[v] = null; }
  }
  return { n: a.feats.n, events, f0, top: topK, topP, margin, feats: a.feats };
}

/** 元の sr と、もう一方の sr（44.1 kHz なら 48 kHz、48 kHz なら 44.1 kHz。それ以外は 48 kHz）で octaveOfCluster() を掛けて並べる */
export function octaveCompare(x, sr, opts = {}) {
  const to = sr === 48000 ? 44100 : 48000;
  return { sr, to, at: octaveOfCluster(x, sr, opts), up: octaveOfCluster(resample(x, sr, to), to, opts) };
}

const pct = (a, b) => b ? `${a}/${b}（${Math.round(a / b * 100)}%）` : '—';
const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const khz = sr => `${+(sr / 1000).toFixed(1)} kHz`;

/**
 * 表。groups は [{ name, items: [{ label, oct }] }]（oct は octaveCompare() の戻り値。label は「ファイル @秒」）。oct の無い項目は数えない。
 * 案ごとに (1) 元の sr で本体 0 回でない塊のうち、1 位が base から変わる塊（＝副作用。base 自身は 0）、(2) 元の sr の塊の f0 中央値、
 * (3) 声 1 回の f0 が base から 20% 以上動く回数、(4) sr を変えて 1 位が変わる塊（うち、元の sr の 1 位と 2 位の差が 2 ポイントを超える「接戦ではない」もの）。
 * 読み方: (4) が base の数より減り、(1) が小さい案が「狙いどおりで副作用が小さい」。(1) が base の数字（12-24 の 6/70）と同じくらい動く案は、直したのではなく別の揺れを足しただけ。
 */
export function octaveReport(groups) {
  const gs = groups.map(g => ({ ...g, items: (g.items || []).filter(it => it && it.oct && it.oct.at && it.oct.up) })).filter(g => g.items.length);
  if (!gs.length) return { md: '', result: {} };
  const srs = [...new Set(gs.flatMap(g => g.items.map(it => it.oct.sr)))];
  let md = `### 声 1 回の f0 の「オクターブ飛び」の直し候補（plan #13b 設計メモ 8、2026-12-25。机上、本体は触っていない）\n\n`;
  md += `塊ごとに本体と同じ \`analyzeSamples()\` を掛け、声 1 回の f0 を「いま（picks の中央値）」と直し案 A／A′／B／C／D／D′ で出し直し、f0 だけ差し替えた \`rules()\` の 1 位を比べる（長さ・間隔・cent は同じ）。`;
  md += `「sr を変えて」は元の sr（${srs.map(khz).join('・')}）の塊を \`tests/lab/resample.mjs\` でもう一方（44.1 ↔ 48 kHz）に変えて同じことをしたもの。12-24 の数字（いま）: ESC-50 の吠えの塊 70 中 6 で 1 位が変わり、うち接戦（差 ≤ 2 ポイント）4・オクターブ飛び 2。\n\n`;
  const result = {};
  for (const g of gs) {
    const items = g.items.filter(it => it.oct.at.n > 0);
    const sr = items[0]?.oct.sr ?? g.items[0].oct.sr, to = items[0]?.oct.to ?? g.items[0].oct.to;
    md += `**${g.name}**（塊 ${g.items.length}、元の sr で判定の出る塊 ${items.length}、${khz(sr)} → ${khz(to)}）\n\n`;
    md += `| 直し案 | ${khz(sr)} で 1 位が「いま」から変わる塊 | ${khz(sr)} の塊の f0 中央値 Hz | 声の f0 が 20% 以上動く回数 | sr を変えて 1 位が変わる塊 | うち接戦ではない |\n|---|---|---|---|---|---|\n`;
    const res = {};
    for (const v of VARIANTS) {
      const changed = items.filter(it => it.oct.at.top[v] !== it.oct.at.top.base).length;
      const f0s = items.map(it => it.oct.at.f0[v]).filter(h => h > 0);
      const evAll = items.flatMap(it => it.oct.at.events), evMoved = evAll.filter(e => e.f0.base > 0 && e.f0[v] > 0 && Math.abs(e.f0[v] / e.f0.base - 1) >= 0.2).length;
      const both = items.filter(it => it.oct.up.n > 0);
      const flipped = both.filter(it => it.oct.at.top[v] !== it.oct.up.top[v]);
      const flippedWide = flipped.filter(it => it.oct.at.margin[v] > CLOSE_MARGIN).length;
      res[v] = { changed, clusters: items.length, f0Median: q(f0s, 0.5), eventsMoved: evMoved, events: evAll.length, flipped: flipped.length, flippedWide, both: both.length };
      md += `| ${VARIANT_LABEL[v]} | ${v === 'base' ? '—' : pct(changed, items.length)} | ${f0s.length ? Math.round(q(f0s, 0.5)) : '—'} | ${v === 'base' ? '—' : pct(evMoved, evAll.length)} | ${pct(flipped.length, both.length)} | ${flippedWide} |\n`;
    }
    result[g.name] = res;
    // 1 位が動いた塊の一覧（元の sr で「いま」から変わる塊、または「いま」で sr を変えて 1 位が変わる塊）。多いときは 20 塊まで
    const moved = items.filter(it => VARIANTS.some(v => it.oct.at.top[v] !== it.oct.at.top.base) || (it.oct.up.n > 0 && it.oct.at.top.base !== it.oct.up.top.base));
    if (moved.length) {
      md += `\n| 塊 | 回数 | picks（Hz、いま／C） | ${VARIANTS.map(v => `${v} f0 → 1 位（${khz(sr)} ／ ${khz(to)}）`).join(' | ')} |\n|---|---|---|${VARIANTS.map(() => '---').join('|')}|\n`;
      const cell = (it, v) => { const A = it.oct.at, U = it.oct.up; const lab = o => o.top[v] ? `${CAT[o.top[v]].label} ${Math.round(o.topP[v] * 100)}%` : '—'; return `${Math.round(A.f0[v])} → ${lab(A)} ／ ${Math.round(U.f0[v])} → ${lab(U)}`; };
      for (const it of moved.slice(0, 20)) {
        const ev = it.oct.at.events;
        const picks = ev.length === 1 ? `[${ev[0].picks.join(' ')}] ／ [${ev[0].picksC.join(' ')}]` : `${ev.length} 回（1 回ごとに ${ev.map(e => e.picks.length).join('・')} pick）`;
        md += `| ${it.label} | ${it.oct.at.n} | ${picks} | ${VARIANTS.map(v => cell(it, v)).join(' | ')} |\n`;
      }
      if (moved.length > 20) md += `\n（${moved.length} 塊のうち 20 塊まで）\n`;
    }
    md += '\n';
  }
  md += `- 読み方: 「sr を変えて 1 位が変わる塊」が「いま」より減り、「${srs.map(khz).join('・')} で 1 位が変わる塊」が小さい案が、狙い（1 回だけの塊の f0 がオクターブで飛ばない）に効いて副作用が小さい。接戦（差 ≤ 2 ポイント）はどちらに転んでも不思議がないので「うち接戦ではない」を見る。C は pick ごとに効くので「声の f0 が動く回数」が多めに出る＝吠えの f0 の分布（12-05 の 541 Hz）が上にずれるなら別の副作用。D／D′（12-26）は偶数個の真ん中 2 値が割れた声だけを動かす最小版なので「声の f0 が動く回数」が 1〜2% に収まるかを見る（A′・C は 13%。12-25 の run で A′ は吠え以外も全体に持ち上げたので保留）。ただし 12-26 のこの作業環境の結果では、D／D′ は 44.1 kHz の「どちらでもない平均」は直すが 44.1 ↔ 48 kHz の飛びは減らない＝もう一方の sr では pick が奇数個（[694 184 184]）になって中央値が低い方に落ちるので、偶数個のときだけ直しても飛びは残る。\n`;
  md += `- 入れるなら、案を 1 つ選んで本体 \`features.js\`（A／A′／B／D／D′ は \`events[].f0\` の 1〜3 行、C は \`pitch()\` の局所最大の選び方）→ fixtures の f0 が同じか単体テストで固定 → E2E → sw の VERSION。正解ラベルとは独立に直せる種類（12-24）。\n`;
  return { md: md + '\n', result };
}
