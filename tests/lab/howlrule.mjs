// howlrule.mjs — 「遠吠え が 威嚇 に落ちる」件の直し案を机上で数える（plan #13b 設計メモ 5 の続き、2026-12-14。純粋関数、tests/lab だけ。本体は触っていない）
//
// 12-13 の run 49009937178 で、2 段目で拾えた FSD50K の遠吠え 220105・220106 の塊は どちらも 威嚇（38%・52%）だった。
// いまのルールは「1回が長い声」longD が さみしい（0.5）と 威嚇（0.3）の両方に効き、遠吠えは f0 が低め（lowP）なので 威嚇 が勝つ。
// 飼い主の感覚では遠吠えは「さみしい・呼んでいる」に近いことが多いので、正解ラベルが来たときに見直す候補を 3 つ用意し、
// 「1 位が変わる単位の数」を ESC-50 の吠えの塊・犬以外・Dog play pant・FSD50K（本体で拾えた塊と 2 段目で拾えた塊）で数える。
//
//   howlTerm(f)           → 0〜1  「とても長い 1 声」: dur が 0.8 秒で 0、1.4 秒で 1。f0 が取れていない声（息・騒音）には 0。
//                           ふつうの吠え（1 回 0.1〜0.3 秒、ESC-50 の塊で最長でも 0.7 秒台）では 0 なので、吠えの塊の判定は 1 つも動かない
//   VARIANTS              → A: さみしい に 0.4 × howl を足す（足すだけ）
//                           B: 威嚇 の lowP の項を (1 − howl) 倍にする（長い声では「低い」を 威嚇 の根拠にしない。うなり は 0.6 秒以下なので不変）
//                           C: A と B の両方
//   rulesVariant(f, v)    → 本体 rules() と同じ材料（terms・WEIGHTS）に案 v を当てた 6 つの気持ちの割合（合計 1）。howl = 0 なら rules() と同じ
//   compareTop(f)         → { howl, base, A, B, C } 1 位（本体と各案）
//   howlRuleReport(rows, ppRows, fsdRows) → Markdown（種類ごとに「判定の出る単位」「長い声」「各案で 1 位が変わる数（どこからどこへ）」、長い声の単位の一覧）
import { terms, WEIGHTS, CATS, CAT, norm, rules, top } from '../../app/js/classify.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const HOWL = { from: 0.8, to: 1.4, lonelyAdd: 0.4 };

/** 「とても長い 1 声」の当てはまり（0〜1）。f0 が取れていなければ 0 */
export function howlTerm(f, { from = HOWL.from, to = HOWL.to } = {}) {
  if (!f || !(f.f0 > 0)) return 0;
  return clamp((f.dur - from) / (to - from), 0, 1);
}

export const VARIANTS = {
  A: { key: 'A', label: `A: さみしい に +${HOWL.lonelyAdd}×howl`, lonelyAdd: HOWL.lonelyAdd, dampLowP: false },
  B: { key: 'B', label: 'B: 威嚇 の lowP を (1−howl) 倍', lonelyAdd: 0, dampLowP: true },
  C: { key: 'C', label: 'C: A と B の両方', lonelyAdd: HOWL.lonelyAdd, dampLowP: true },
};

/** 案 v を当てたルールのスコア（合計 1）。howl = 0 のときは本体 rules() と同じ数字 */
export function rulesVariant(f, v) {
  const t = terms(f), h = howlTerm(f), s = {};
  for (const c of CATS) {
    s[c.k] = WEIGHTS[c.k].reduce((a, [name, w]) => {
      const damp = v.dampLowP && c.k === 'threat' && name === 'lowP' ? 1 - h : 1;
      return a + w * t[name] * damp;
    }, 0);
  }
  s.lonely += (v.lonelyAdd || 0) * h;
  return norm(s);
}

/** 本体と各案の 1 位と % */
export function compareTop(f) {
  const pick = s => { const k = top(s).k; return { k, p: +s[k].toFixed(2) }; };
  const out = { howl: +howlTerm(f).toFixed(2), base: pick(rules(f)) };
  for (const v of Object.values(VARIANTS)) out[v.key] = pick(rulesVariant(f, v));
  return out;
}

/** 行（features-check.mjs の analyze()）から「判定の出る単位」を集める。塊は本体で 1 回以上拾えたもの＋ 2 段目で拾えたもの（cap.second） */
const featsOf = c => ({ n: c.n, dur: c.dur, gap: c.gap ?? 0, f0: c.f0 || 0, cent: c.cent || 0, gapCv: c.gapCv ?? 1 });
export function unitsOf(list, { mode = 'clusters' } = {}) {
  const out = [];
  for (const r of list) {
    const id = r.id ?? r.file ?? '';
    const items = mode === 'clusters' ? (r.clusterDrops ?? []).map((c, i) => ({ c, id: `${id}#${i + 1}` })) : [{ c: r, id }];
    for (const { c, id: uid } of items) {
      if (c.n > 0) out.push({ id: uid, stage: '本体', f: featsOf(c) });
      else if (c.cap?.second?.n > 0) out.push({ id: uid, stage: '2 段目', f: featsOf(c.cap.second) });
    }
  }
  return out;
}

/**
 * 種類ごとの表 → Markdown。rows: ESC-50・CC0（塊 = clusterDrops）、ppRows: Dog play pant の切り出し（1 行 = 1 塊）、fsdRows: FSD50K（塊とファイル全体）。
 * 1 位が変わる単位は「いま→案」の内訳つき。長い声（howl > 0）の単位は 1 本ずつ一覧に（長さ・f0・cent と各案の 1 位）。
 */
export function howlRuleReport(rows = [], ppRows = [], fsdRows = [], { maxLines = 40 } = {}) {
  const escDogs = rows.filter(r => r.source === 'ESC-50' && r.category === 'dog');
  const escOther = rows.filter(r => r.source === 'ESC-50' && r.category !== 'dog');
  const cc0 = rows.filter(r => r.source === 'CC0');
  const groups = [
    ['ESC-50 吠え（塊）', unitsOf(escDogs)],
    ['ESC-50 犬以外 8 クラス（塊）', unitsOf(escOther)],
    ...(cc0.length ? [['CC0 5 本（塊）', unitsOf(cc0)]] : []),
    ...(ppRows.length ? [...new Set(ppRows.map(r => r.category))].map(t => [`Dog play pant ${t}（切り出し）`, unitsOf(ppRows.filter(r => r.category === t), { mode: 'file' })]) : []),
    ...(fsdRows.length ? [...new Set(fsdRows.map(r => r.fsdKind ?? '（印なし）'))].map(k => [`FSD50K CC0 ${k}（塊）`, unitsOf(fsdRows.filter(r => (r.fsdKind ?? '（印なし）') === k))]) : []),
    ...(fsdRows.length ? [['FSD50K CC0 全部（塊）', unitsOf(fsdRows)], ['FSD50K CC0 全部（ファイル全体）', unitsOf(fsdRows, { mode: 'file' })]] : []),
  ].filter(([, us]) => us.length);
  if (!groups.length) return '';
  const L = k => CAT[k]?.label ?? k;
  const changes = (us, key) => {
    const cnt = {};
    for (const u of us) if (u.cmp[key].k !== u.cmp.base.k) { const t = `${L(u.cmp.base.k)}→${L(u.cmp[key].k)}`; cnt[t] = (cnt[t] || 0) + 1; }
    const total = Object.values(cnt).reduce((a, b) => a + b, 0);
    return total ? `**${total}**（${Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([t, v]) => `${t} ${v}`).join('・')}）` : '0';
  };
  for (const [, us] of groups) for (const u of us) u.cmp = compareTop(u.f);
  let md = `### 「遠吠え が 威嚇 に落ちる」件の直し案と副作用（plan #13b 設計メモ 5 の続き、2026-12-14。机上、本体は触っていない）\n\n`;
  md += `12-13 の run で 2 段目で拾えた遠吠え 220105・220106 の塊は どちらも 威嚇 だった（「1回が長い声」は さみしい・威嚇 の両方に効き、f0 が低めなので 威嚇 が勝つ）。直す候補 3 つを、いまの \`terms()\`・\`WEIGHTS\` に「とても長い 1 声」\`howl = clamp((dur − ${HOWL.from}) / ${(HOWL.to - HOWL.from).toFixed(1)}, 0, 1)\`（f0 が取れていなければ 0）を足した形で当て、**1 位が変わる単位の数**を数えた。${Object.values(VARIANTS).map(v => `**${v.label}**`).join('、')}。ふつうの吠え（1 回 0.1〜0.3 秒）では howl = 0 なので、数字が動き得るのは 1 回が 0.8 秒を超える声（遠吠え・長い うなり・続く騒音）だけ。単位は本体で 1 回以上拾えた塊＋ 2 段目で拾えた塊。**判定の数字はここでは変えていない**（正解ラベルが来てから）。\n\n`;
  md += `| 音 | 判定の出る単位 | 長い声（howl > 0） | ${Object.values(VARIANTS).map(v => `${v.key} で 1 位が変わる`).join(' | ')} |\n|---|---|---|${Object.keys(VARIANTS).map(() => '---').join('|')}|\n`;
  for (const [name, us] of groups) {
    const long = us.filter(u => u.cmp.howl > 0);
    md += `| ${name} | ${us.length} | ${long.length} | ${Object.keys(VARIANTS).map(k => changes(us, k)).join(' | ')} |\n`;
  }
  const longs = groups.flatMap(([name, us]) => us.filter(u => u.cmp.howl > 0).map(u => ({ name, ...u }))).sort((a, b) => b.f.dur - a.f.dur);
  if (longs.length) {
    md += `\n#### 長い声（howl > 0）の単位の一覧（長さ順、${Math.min(longs.length, maxLines)}/${longs.length} 本）\n\n`;
    md += `| 音 | ID | 拾った段 | 回数 | 長さ ms | f0 Hz | cent Hz | howl | いま | ${Object.keys(VARIANTS).join(' | ')} |\n|---|---|---|---|---|---|---|---|---|${Object.keys(VARIANTS).map(() => '---').join('|')}|\n`;
    const cell = c => `${L(c.k)} ${Math.round(c.p * 100)}%`;
    for (const u of longs.slice(0, maxLines)) {
      md += `| ${u.name} | ${u.id} | ${u.stage} | ${u.f.n} | ${Math.round(u.f.dur * 1000)} | ${u.f.f0 || '—'} | ${u.f.cent || '—'} | ${u.cmp.howl} | ${cell(u.cmp.base)} | ${Object.keys(VARIANTS).map(k => (u.cmp[k].k !== u.cmp.base.k ? `**${cell(u.cmp[k])}**` : cell(u.cmp[k]))).join(' | ')} |\n`;
    }
  }
  md += `\n- 読み方: ESC-50 の吠えの塊・Dog play pant の うなり（0.6 秒以下）で 0 なら、案は連吠え・うなり の判定を壊さない。FSD50K の遠吠え 220105・220106 が A／B／C で さみしい になるか、ESC-50 犬以外・FSD50K の続く騒音（長い 1 声として拾われたもの）がどれだけ さみしい に寄るかが副作用。B だけで さみしい にならない遠吠えは cent が低い（dark が 威嚇 に残る）声。\n\n`;
  return md;
}
