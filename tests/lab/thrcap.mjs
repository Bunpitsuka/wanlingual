// thrcap.mjs — 検出のしきい値の「2 段目」の副作用を数える（plan #13b 設計メモ 9、2026-12-11。純粋関数、tests/lab だけ）
// 2026-12-12: 2 段目を本体に入れた（features.js analyzeSamples() の opts.secondStage、app.js の analyzeMicCluster() が mic.js の塊で 0 回のときだけ掛け直す）。
// ここの thr2・n2 はその本体と同じ数字（単体テストで固定）。表は引き続き「0 回の単位のうち 2 段目で拾えるもの」を数える。
//
// 本体 features.js の analyzeSamples() の しきい値 = max(静かな 20% 点 × 4, ピーク × 0.18, 0.004) は、塊（やファイル）の中に
// 静かな区間が無いと 20% 点 × 4 がピークを超えて回数 0 → 判定が出ない（FSD50K の CC0 86 本で 11 本中 9 本、塊で掛け直すと 0 回の 9 本。
// 遠吠え・長い うなり のように 1.5 秒を超える 1 声でも起こる。docs/accuracy.md 12-09・12-10）。
// 直す候補（設計メモ 9 (a)）: thr2 = max(min(20% 点 × 4, ピーク × cap), ピーク × 0.18, 0.004)、cap = 0.5（20% 点 × 4 をピークの半分で頭打ち）。
// 入れ方の本命（設計メモ 9 (c)・(d)）: 通常の塊は従来どおり、「mic.js が検出したのに analyzeSamples() が 0 回」のときだけ 2 段目として thr2 で掛け直す。
// → ここでは「0 回の単位（塊・切り出し・ファイル）のうち、2 段目で 1 回以上になるもの」を数える。吠えの塊で増える＝拾い直せる、犬以外で増える＝副作用。
//
//   frameRms(x)                     → { rms, peak, floor }   本体と同じ frame 1024 / hop 256 の RMS、ピーク、静かな 20% 点
//   thresholds(x, { cap, thrAbs })  → { thr, thr2, peak, floor4, headroomDb, capped }
//       thr  = 本体と同じ しきい値、thr2 = 2 段目の しきい値、headroomDb = 20·log10(20% 点 × 4 ÷ ピーク)（0 以上なら本体は 0 回になり得る）、
//       capped = 頭打ちが効いた（20% 点 × 4 > ピーク × cap）
//   countEvents(rms, thr, sr)       → { n, durs, levels }    本体と同じ区切り（90 ms 未満の切れ目は結合、45 ms 未満は捨てる）の声の回数。
//       ピッチ・cent は出さない（判定 rules() には f0・cent が要るので、2 段目の「ルール 1 位」は本体に入れてから見る）
//   secondStage(x, sr, opts)        → { n, n2, headroomDb, capped, thrDb, thr2Db, peakDb, second }  1 つの単位（塊・切り出し・ファイル）の本体の回数 n と 2 段目の回数 n2。
//       second（2026-12-13）: 本体 0 回 → 2 段目で 1 回以上の単位だけ、本体 analyzeSamples(secondStage: true) の特徴量と rules() の 1 位 { n, dur, gap, gapCv, f0, cent, top, topP }
//       （遠吠え・長い うなり がどの気持ちに落ちるかを見る。判定の数字は本体と同じ）。それ以外は null
//   secondStageTop(x, sr, opts)     → second の中身（上）
//   thrCapReport(rows, ppRows, fsdRows, opts) → Markdown（種類ごとに 単位の数・0 回・2 段目で拾える・headroom の分布、2 段目で拾えた単位のルール 1 位の内訳）
import { analyzeSamples } from '../../app/js/features.js';
import { rules, top, CAT } from '../../app/js/classify.js';
export const FRAME = 1024, HOP = 256;

/** 本体 analyzeSamples() と同じフレーム RMS（frame 1024 / hop 256）、ピーク、静かな 20% 点 */
export function frameRms(x, { frame = FRAME, hop = HOP } = {}) {
  const n = x.length;
  const frames = Math.max(1, Math.floor((n - frame) / hop));
  const rms = new Float32Array(frames);
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    let s = 0; const o = f * hop;
    for (let i = 0; i < frame; i++) { const v = x[o + i] || 0; s += v * v; }
    rms[f] = Math.sqrt(s / frame);
    if (rms[f] > peak) peak = rms[f];
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const floor = sorted[Math.floor(frames * 0.2)] || 0;
  return { rms, peak, floor };
}

/** 本体の しきい値 thr と 2 段目の thr2。cap = null なら thr2 = thr（頭打ちなし） */
export function thresholds(x, { cap = 0.5, thrAbs = 0.004, frame = FRAME, hop = HOP } = {}) {
  const { rms, peak, floor } = frameRms(x, { frame, hop });
  const floor4 = floor * 4;
  const thr = Math.max(floor4, peak * 0.18, thrAbs);
  const capped = cap != null && floor4 > peak * cap;
  const thr2 = Math.max(cap != null ? Math.min(floor4, peak * cap) : floor4, peak * 0.18, thrAbs);
  const headroomDb = peak > 0 && floor4 > 0 ? 20 * Math.log10(floor4 / peak) : null;
  return { rms, peak, floor, floor4, thr, thr2, capped, headroomDb };
}

/** 本体と同じ区切りで声の回数を数える（しきい値を越えた区間 → 90 ms 未満の切れ目は結合 → 45 ms 未満は捨てる） */
export function countEvents(rms, thr, sr, { hop = HOP } = {}) {
  const frames = rms.length;
  const ev = [];
  let inEv = false, st = 0;
  for (let f = 0; f <= frames; f++) {
    const on = f < frames && rms[f] > thr;
    if (on && !inEv) { inEv = true; st = f; }
    else if (!on && inEv) { inEv = false; ev.push({ s: st, e: f }); }
  }
  const gapF = Math.round(0.09 * sr / hop), minF = Math.round(0.045 * sr / hop);
  const merged = [];
  for (const e of ev) {
    const last = merged[merged.length - 1];
    if (last && e.s - last.e < gapF) last.e = e.e; else merged.push({ ...e });
  }
  const events = merged.filter(e => e.e - e.s >= minF);
  const levels = events.map(e => { let m = 0; for (let f = e.s; f < e.e; f++) if (rms[f] > m) m = rms[f]; return m; });
  return { n: events.length, durs: events.map(e => (e.e - e.s) * hop / sr), levels };
}

const dbOf = v => Number.isFinite(v) && v > 0 ? +(20 * Math.log10(v)).toFixed(1) : null;

/**
 * 1 つの単位（塊・切り出し・ファイル）の、本体の回数 n と 2 段目の回数 n2。
 * n は本体 analyzeSamples().feats.n と同じになる（単体テストで固定）。n2 は 2 段目の しきい値で数え直した回数（頭打ちが効かなければ n と同じ）。
 */
export function secondStage(x, sr, opts = {}) {
  const t = thresholds(x, opts);
  const n = countEvents(t.rms, t.thr, sr).n;
  const n2 = t.capped ? countEvents(t.rms, t.thr2, sr).n : n;
  const second = n === 0 && n2 > 0 ? secondStageTop(x, sr, opts) : null;
  return { n, n2, headroomDb: t.headroomDb == null ? null : +t.headroomDb.toFixed(1), capped: t.capped, thrDb: dbOf(t.thr), thr2Db: dbOf(t.thr2), peakDb: dbOf(t.peak), second };
}

/**
 * 2 段目で拾えた単位の特徴量とルール判定 1 位（2026-12-13）。本体と同じ analyzeSamples(x, sr, { secondStage: true }) を掛けて、
 * 長さ dur・f0・cent と rules() の 1 位・その %。回数 0 なら null。cap は本体に固定（0.5）なので opts.cap は見ない（thrAbs だけ渡す）。
 */
export function secondStageTop(x, sr, opts = {}) {
  const a = analyzeSamples(x, sr, { ...(opts.thrAbs != null ? { thrAbs: opts.thrAbs } : {}), secondStage: true });
  const f = a.feats;
  if (!f.n) return null;
  const r = rules(f), t = top(r);
  // gap・gapCv（2026-12-14）: howlrule.mjs が同じ特徴量でルールの直し案を当て直すために持つ（1 回の声なら gap 0・gapCv 1 ＝本体と同じ）
  return { n: f.n, dur: +f.dur.toFixed(3), gap: +f.gap.toFixed(3), gapCv: +f.gapCv.toFixed(2), f0: Math.round(f.f0), cent: Math.round(f.cent), top: t.k, topP: +r[t.k].toFixed(2) };
}

/**
 * 種類ごとの表 → Markdown。
 * rows: ESC-50・CC0 の行（features-check.mjs の analyze()。rows[].clusterDrops[].cap に塊ごとの secondStage() の結果、rows[].cap にファイル全体の結果）。
 * ppRows: Dog play pant の切り出し（1 行 = 1 塊、rows[].cap）。fsdRows: FSD50K の CC0（rows[].cap がファイル全体、clusterDrops[].cap が塊）。
 * 単位は「本体 mic.js が検出した塊」に当たるもの＝ESC-50・FSD50K は塊（clusterDrops）、Dog play pant は注釈の切り出し。FSD50K はファイル全体の行も出す
 * （拾えなかった 11 本は塊が無いので、ファイル全体で 2 段目が効くかを見る）。
 * 列: 単位の数、本体が 0 回、2 段目で 1 回以上になる（＝直す候補で増える判定）、本体が 1 回以上の単位で回数が変わる（頭打ちが効いた単位。回数は thr を下げるので増えるだけ）、
 * headroom（20% 点 × 4 ÷ ピーク、dB）の中央値と 25–75%、頭打ちが効く割合（> cap の dB）。
 */
export function thrCapReport(rows, ppRows = [], fsdRows = [], { cap = 0.5 } = {}) {
  const capDb = (20 * Math.log10(cap)).toFixed(0);
  const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  const f1 = v => v == null ? '—' : v.toFixed(1);
  const topTag = cap => cap.second ? `（${CAT[cap.second.top]?.label ?? cap.second.top} ${Math.round(cap.second.topP * 100)}%）` : '';
  const share = (arr, pred) => arr.length ? `${Math.round(arr.filter(pred).length / arr.length * 100)}%` : '—';
  const units = {
    esc: list => list.flatMap(r => (r.clusterDrops ?? []).map(c => c.cap).filter(Boolean)),
    file: list => list.map(r => r.cap).filter(Boolean),
  };
  const line = (name, us, note = '') => {
    if (!us.length) return `| ${name} | 0 | — | — | — | — | — | — | ${note} |\n`;
    const zero = us.filter(u => u.n === 0), gained = zero.filter(u => u.n2 > 0);
    const nonzero = us.filter(u => u.n > 0), changed = nonzero.filter(u => u.n2 !== u.n);
    const hr = us.map(u => u.headroomDb).filter(Number.isFinite);
    return `| ${name} | ${us.length} | ${zero.length} | **${gained.length}** | ${changed.length}/${nonzero.length} | ${f1(q(hr, 0.5))} | ${f1(q(hr, 0.25))}–${f1(q(hr, 0.75))} | ${share(hr, v => v > +capDb)} | ${note} |\n`;
  };
  const escDogs = rows.filter(r => r.source === 'ESC-50' && r.category === 'dog');
  const escOther = rows.filter(r => r.source === 'ESC-50' && r.category !== 'dog');
  const cc0 = rows.filter(r => r.source === 'CC0');
  if (!units.esc(escDogs).length && !units.file(ppRows).length && !units.file(fsdRows).length) return '';
  let md = `### 検出のしきい値の「2 段目」（20% 点 × 4 をピーク × ${cap} で頭打ち）で拾えるようになる塊と副作用（plan #13b 設計メモ 9、2026-12-11。机上、本体は触っていない）\n\n`;
  md += `本体の しきい値 = max(静かな 20% 点 × 4, ピーク × 0.18, 0.004) は、塊の中に静かな区間が無いと 20% 点 × 4 がピークに迫り回数 0 になる。2 段目の案は \`thr2 = max(min(20% 点 × 4, ピーク × ${cap}), ピーク × 0.18, 0.004)\` を **本体が 0 回のときだけ** 掛け直す（設計メモ 9 (c) の後者）。各単位（ESC-50・FSD50K は本体 mic.js と同じ区切りの塊、Dog play pant は注釈の切り出し）に本体の回数 n と 2 段目の回数 n2 を出した。「2 段目で拾える」が吠え・うなり・遠吠えで増えれば値打ち、犬以外・人の声で増えれば副作用（犬の声チェックがオフのときに判定が出てしまう数）。headroom = 20·log10(20% 点 × 4 ÷ ピーク)。${capDb} dB を超える単位で頭打ちが効く（0 dB 以上なら本体は 0 回になり得る）。「1 回以上の単位で回数が変わる」は 2 段目を常に掛けた場合の参考（本命の形では掛けないので判定は不変）。2 段目で拾えた単位には本体と同じ \`analyzeSamples(secondStage: true)\` を掛けて、ルール判定 1 位の内訳を下の表に出す（2026-12-13。遠吠え・長い うなり がどの気持ちに落ちるか）。\n\n`;
  md += `| 音 | 単位 | 本体 0 回 | 2 段目で拾える | 1 回以上の単位で回数が変わる | headroom 中央値 dB | 25–75% | 頭打ちが効く（> ${capDb} dB） | 備考 |\n|---|---|---|---|---|---|---|---|---|\n`;
  md += line('ESC-50 吠え（塊）', units.esc(escDogs), '基準。ここで増える＝拾い直せる吠え');
  const otherCats = [...new Set(escOther.map(r => r.category))].sort();
  md += line('ESC-50 犬以外 8 クラス（塊）', units.esc(escOther), '副作用。続く音（雨・エンジン…）が拾われる数');
  for (const cat of otherCats) md += line(`　犬以外: ${cat}`, units.esc(escOther.filter(r => r.category === cat)));
  for (const r of cc0.sort((a, b) => a.file.localeCompare(b.file))) md += line(`CC0 ${r.file}（塊）`, units.esc([r]));
  if (ppRows.length) {
    const types = [...new Set(ppRows.map(r => r.category))];
    const order = ['dog(pp:growl)', 'dog(pp:bark)', 'dog(pp:whine)', 'dog(pp:pant)', 'dog(pp:moan)', 'dog(pp:mixed)', 'human(pp)'];
    types.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
    for (const t of types) {
      const list = ppRows.filter(r => r.category === t);
      const note = t === 'human(pp)' ? '副作用。犬と遊ぶ人の声（本体 6/20 → 2 段目で？）' : t === 'dog(pp:mixed)' ? '人の声入り も含む（混ざり）' : '';
      md += line(`Dog play pant ${t}（切り出し）`, units.file(list), note);
    }
  }
  if (fsdRows.length) {
    const kinds = [...new Set(fsdRows.map(r => r.fsdKind ?? '（印なし）'))];
    for (const k of kinds) md += line(`FSD50K CC0 ${k}（塊）`, units.esc(fsdRows.filter(r => (r.fsdKind ?? '（印なし）') === k)));
    md += line('FSD50K CC0 全部（塊）', units.esc(fsdRows), '12-10: 塊で 0 回の本 9（吠え 4・Dog だけ 5）');
    md += line('FSD50K CC0 全部（ファイル全体）', units.file(fsdRows), '拾えなかった 11 本（塊なし）がここで拾えるか');
    // 遠吠え（Howl 60〜88%、12-10 の「長い 1 声」の実例）と、ファイル全体で 0 回の本を 1 本ずつ
    const lines = fsdRows.filter(r => r.cap && (r.cap.n === 0 || (r.clusterDrops ?? []).some(c => c.cap && c.cap.n === 0))).map(r => {
      const cl = (r.clusterDrops ?? []).filter(c => c.cap);
      return `${r.id} ${r.fsdKind ?? ''}: ファイル全体 ${r.cap.n} → ${r.cap.n2} 回${topTag(r.cap)}（headroom ${f1(r.cap.headroomDb)} dB、ピーク ${f1(r.cap.peakDb)} dBFS）${cl.length ? `、塊 ${cl.map(c => `${c.cap.n}→${c.cap.n2}${topTag(c.cap)}`).join('・')}` : ''}`;
    });
    if (lines.length) md += `\n- FSD50K で本体が 0 回だった本（ファイル全体か塊）: ${lines.join('／')}\n`;
  }
  md += `\n- 読み方: ESC-50 の吠えの塊は 12-10 の机上測定どおりなら「0 回の 2 塊だけ拾える、ほかは不変」、犬以外は 13 塊ほどが新たに拾われる。Dog play pant の人の声・FSD50K の「ピーク周り」で騒音が主役の本がどれだけ増えるかが、2 段目を本体に入れるかの判断材料（入れるなら 犬の声チェックが効く条件で）。気持ちの判定の数字はここでは変えていない。\n`;
  // 2 段目で拾えた単位のルール判定 1 位（2026-12-13）。本体 app.js が 2 段目で判定するのと同じ特徴量
  const groups = [
    ['ESC-50 吠え（塊）', units.esc(escDogs)],
    ['ESC-50 犬以外 8 クラス（塊）', units.esc(escOther)],
    ...(ppRows.length ? [...new Set(ppRows.map(r => r.category))].map(t => [`Dog play pant ${t}（切り出し）`, units.file(ppRows.filter(r => r.category === t))]) : []),
    ...(fsdRows.length ? [...new Set(fsdRows.map(r => r.fsdKind ?? '（印なし）'))].map(k => [`FSD50K CC0 ${k}（塊）`, units.esc(fsdRows.filter(r => (r.fsdKind ?? '（印なし）') === k))]) : []),
    ...(fsdRows.length ? [['FSD50K CC0 全部（塊）', units.esc(fsdRows)], ['FSD50K CC0 全部（ファイル全体）', units.file(fsdRows)]] : []),
  ].map(([name, us]) => [name, us.filter(u => u.second)]).filter(([, us]) => us.length);
  if (groups.length) {
    md += `\n#### 2 段目で拾えた単位のルール判定 1 位（本体 app.js が 2 段目で出す判定と同じ特徴量。1 位の内訳・長さ・f0）\n\n`;
    md += `| 音 | 2 段目で拾えた | ルール 1 位の内訳 | 回数 中央値 | 長さ 中央値 ms | f0 中央値 Hz（取れた割合） | cent 中央値 Hz |\n|---|---|---|---|---|---|---|\n`;
    for (const [name, us] of groups) {
      const sec = us.map(u => u.second);
      const cnt = {}; for (const s2 of sec) cnt[s2.top] = (cnt[s2.top] || 0) + 1;
      const tops = Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${CAT[k]?.label ?? k} ${v}`).join('・');
      const f0s = sec.map(s2 => s2.f0).filter(v => v > 0);
      md += `| ${name} | ${sec.length} | ${tops} | ${q(sec.map(s2 => s2.n), 0.5)} | ${Math.round(q(sec.map(s2 => s2.dur), 0.5) * 1000)} | ${f0s.length ? `${q(f0s, 0.5)}（${Math.round(f0s.length / sec.length * 100)}%）` : '—（0%）'} | ${q(sec.map(s2 => s2.cent), 0.5)} |\n`;
    }
    md += `\n- 読み方: 遠吠え・長い うなり は 1 回の長い声になるので、ルールの「1回が長い声」（さみしい・威嚇）に当たるはず。犬以外の続く音（鶏・拍手・乗り物）がどの気持ちに出るかは、犬の声チェックがオフのときの見え方。判定の数字は本体と同じで、ここで変えてはいない。\n`;
  }
  return md + '\n';
}
