// resample.mjs — 検証用のサンプリング周波数の変換（窓付き sinc、純粋関数。本体には入れていない）。
//
// 2026-12-24: fixtures・ESC-50 は全部 44.1 kHz だが、スマホの AudioContext はたいてい 48 kHz（Android、近年の iPhone）。
// 「同じ声を 44.1 kHz と 48 kHz で読んだとき、本体の特徴量・判定が同じか」を単体テストと lab で見るための道具。
// app/lab/yamnet.js の resampleTo16k（線形補間＋粗い平均）は YAMNet 用の荒い変換なので、ここでは高域をなるべく保つ窓付き sinc にする
// （ffmpeg の soxr（precision 28）と比べて、fixtures の本体の特徴量が 1% 以内で一致することをこの作業環境で確認。docs/accuracy.md 2026-12-24）。
//
// 使い方: resample(x, 44100, 48000) → Float32Array（長さ floor(x.length × 48000 / 44100)）

/**
 * 窓付き sinc 補間（Kaiser 窓の代わりに Blackman 窓、片側 taps 個のゼロ交差）。
 * 下げるときはカットオフを出力側のナイキストに置く（エイリアス防止）。上げるときは入力側のナイキスト。
 * @param {Float32Array|number[]} x 入力（モノラル）
 * @param {number} from 入力の sr
 * @param {number} to 出力の sr
 * @param {{ taps?: number }} [opts] taps: 片側のゼロ交差の数（既定 16。大きいほど正確で遅い）
 */
export function resample(x, from, to, { taps = 16 } = {}) {
  if (!(from > 0) || !(to > 0)) throw new Error('resample: sr must be > 0');
  if (from === to) return Float32Array.from(x);
  const ratio = from / to;                       // 出力 1 サンプルが入力の何サンプルぶんか
  const cutoff = Math.min(1, 1 / ratio);         // 入力のナイキストに対する割合（下げるときだけ 1 未満）
  const half = taps / cutoff;                    // 入力サンプル数で見た片側の幅
  const outLen = Math.max(1, Math.floor(x.length / ratio));
  const out = new Float32Array(outLen);
  const n = x.length;
  for (let i = 0; i < outLen; i++) {
    const c = i * ratio;
    const s = Math.max(0, Math.ceil(c - half)), e = Math.min(n - 1, Math.floor(c + half));
    let acc = 0, wsum = 0;
    for (let j = s; j <= e; j++) {
      const t = (j - c) * cutoff;                // sinc の引数（カットオフで縮める）
      const w = blackman((j - c) / half);        // 窓（−1〜1 → 0〜1）
      const k = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * w;
      acc += x[j] * k; wsum += k;
    }
    out[i] = wsum !== 0 ? acc / wsum : 0;        // 端で窓が欠けたぶんを正規化（直流を保つ）
  }
  return out;
}

/** Blackman 窓。u は −1〜1、外は 0 */
function blackman(u) {
  if (u <= -1 || u >= 1) return 0;
  const a = Math.PI * (u + 1);                   // 0〜2π
  return 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
}
