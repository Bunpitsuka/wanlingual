// 大きい zip（zip64・分割 `.z01` + `.zip`）から、必要なファイルだけ抜く読み手（2026-12-06、datasets.md 次の一手 2）。
// FSD50K の eval 音声 zip（`FSD50K.eval_audio.z01` 3.22 GB + `FSD50K.eval_audio.zip` 3.04 GB ＝ 6.26 GB、`zip -s` の分割）から
// CC0 の犬のクリップ 86 本だけを取り出すために書いた。playpant.mjs の zipIndex/zipExtract は Buffer に全部読む前提（zip64 も未対応）なので、
// こちらは **ファイルを読み込まずに位置指定で読む**（fs.readSync）。
//
// 分割 zip の形（`zip -s`、Info-ZIP）: 1 本目 `.z01` の先頭 4 バイトは分割の印（PK 07 08）で、その後ろから最初のローカルヘッダ。
// 中央ディレクトリは最後の `.zip` の末尾にあり、各項目には「何枚目のディスク（0 始まり）」と「そのディスクの先頭からのオフセット」が入る。
// ディスクを順に並べた 1 本の仮想ストリームとして扱えば、オフセットは「前のディスクの大きさの合計 ＋ そのディスクの中のオフセット」になり、
// ディスクをまたぐデータも同じ読み方で読める（つなぎ直し・印の書き換えは要らない）。
// 1 本の zip（分割なし）も同じ関数で読める（ディスク 1 枚）。
// 対応: store / deflate、zip64（4 GB 超のオフセット・65,535 件超）、CRC-32 の照合。暗号化・他の圧縮は未対応（出たら例外）。
import fs from 'node:fs';
import zlib from 'node:zlib';

const SIG = { EOCD: 0x06054b50, EOCD64_LOC: 0x07064b50, EOCD64: 0x06064b50, CEN: 0x02014b50, LOC: 0x04034b50, SPLIT: 0x08074b50 };
const MAX_COMMENT = 65535;

/** 分割ファイルを zip の順に並べる: `.z01`, `.z02`, … の番号順、最後に `.zip`（1 本だけならそのまま） */
export function sortZipParts(names) {
  const num = n => { const m = /\.z(\d+)$/i.exec(n); return m ? Number(m[1]) : Infinity; };
  return [...names].sort((a, b) => num(a) - num(b) || a.localeCompare(b));
}

/** CRC-32（zip の照合用） */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(buf, seed = 0) {
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * ディスク（ファイル）の列を 1 本の仮想ストリームとして位置指定で読む。{ sizes, readAt(off, len) → Buffer } を受ける純粋な形
 * （単体テストでは Buffer の配列、本番では fs のファイル）。
 */
export function virtualReader(sizes, readPart) {
  const starts = []; let total = 0;
  for (const s of sizes) { starts.push(total); total += s; }
  const diskOffset = (disk, off) => { if (disk < 0 || disk >= sizes.length) throw new Error(`zip: ディスク番号 ${disk} が範囲外（${sizes.length} 枚）`); return starts[disk] + off; };
  const readAt = (off, len) => {
    if (off < 0 || off + len > total) throw new Error(`zip: 読む範囲が外れている（${off} + ${len} > ${total}）`);
    const out = Buffer.allocUnsafe(len);
    let done = 0;
    while (done < len) {
      const pos = off + done;
      let d = starts.length - 1; while (d > 0 && starts[d] > pos) d--;
      const inDisk = pos - starts[d], n = Math.min(len - done, sizes[d] - inDisk);
      readPart(d, inDisk, out.subarray(done, done + n));
      done += n;
    }
    return out;
  };
  return { total, sizes, starts, diskOffset, readAt };
}

/** Buffer の配列（ディスクごと）を読む（単体テスト用） */
export function buffersReader(buffers) {
  return virtualReader(buffers.map(b => b.length), (d, off, dst) => buffers[d].copy(dst, 0, off, off + dst.length));
}

/** ファイルの列を読む（fd を開いたまま持つ。close() で閉じる） */
export function filesReader(paths) {
  const fds = paths.map(p => fs.openSync(p, 'r'));
  const sizes = paths.map(p => fs.statSync(p).size);
  const r = virtualReader(sizes, (d, off, dst) => {
    let got = 0;
    while (got < dst.length) {
      const n = fs.readSync(fds[d], dst, got, dst.length - got, off + got);
      if (n <= 0) throw new Error(`zip: ${paths[d]} が途中で終わっている（${off + got}）`);
      got += n;
    }
  });
  r.close = () => { for (const fd of fds) fs.closeSync(fd); };
  r.paths = paths;
  return r;
}

/** 中央ディレクトリの 1 件の extra から zip64（id 0x0001）の値を補う。4 バイトが 0xffffffff（ディスクは 0xffff）の項目だけ、この順で 8 バイトずつ入っている */
function applyZip64(extra, e) {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = extra.readUInt16LE(p), len = extra.readUInt16LE(p + 2);
    if (id === 0x0001) {
      let q = p + 4;
      const take8 = () => { if (q + 8 > p + 4 + len) throw new Error('zip: zip64 の extra が短い: ' + e.name); const v = Number(extra.readBigUInt64LE(q)); q += 8; return v; };
      if (e.usize === 0xffffffff) e.usize = take8();
      if (e.csize === 0xffffffff) e.csize = take8();
      if (e.lh === 0xffffffff) e.lh = take8();
      if (e.disk === 0xffff) { if (q + 4 > p + 4 + len) throw new Error('zip: zip64 の extra が短い: ' + e.name); e.disk = extra.readUInt32LE(q); }
      return;
    }
    p += 4 + len;
  }
}

/** 終端レコード（zip64 なら zip64 の方）を読む → { count, cdSize, cdDisk, cdOffset（そのディスクの中）, zip64 } */
export function readEnd(reader) {
  const tailLen = Math.min(reader.total, 22 + MAX_COMMENT + 20 + 56);
  const tailStart = reader.total - tailLen;
  const tail = reader.readAt(tailStart, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === SIG.EOCD) { eocd = i; break; }
  if (eocd < 0) throw new Error('zip: 終端レコードが無い');
  let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16), cdDisk = tail.readUInt16LE(eocd + 6);
  let zip64 = false;
  const need64 = count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff || cdDisk === 0xffff;
  if (eocd >= 20 && tail.readUInt32LE(eocd - 20) === SIG.EOCD64_LOC) {
    const locDisk = tail.readUInt32LE(eocd - 16), locOff = Number(tail.readBigUInt64LE(eocd - 12));
    const rec = reader.readAt(reader.diskOffset(locDisk, locOff), 56);
    if (rec.readUInt32LE(0) !== SIG.EOCD64) throw new Error('zip: zip64 の終端レコードが壊れている');
    cdDisk = rec.readUInt32LE(20); count = Number(rec.readBigUInt64LE(32)); cdSize = Number(rec.readBigUInt64LE(40)); cdOffset = Number(rec.readBigUInt64LE(48));
    zip64 = true;
  } else if (need64) throw new Error('zip: zip64 なのに zip64 の終端レコードが見つからない');
  return { count, cdSize, cdDisk, cdOffset, zip64 };
}

/**
 * 中央ディレクトリを読んで一覧を返す → [{ name, method, csize, usize, crc, disk, lh（そのディスクの中のローカルヘッダの位置）, off（仮想ストリームでの位置）}]。
 * ディレクトリ項目（末尾 `/`）は含めない。
 */
export function zipEntries(reader) {
  const end = readEnd(reader);
  const cd = reader.readAt(reader.diskOffset(end.cdDisk, end.cdOffset), end.cdSize);
  const out = [];
  let p = 0;
  for (let k = 0; k < end.count; k++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG.CEN) throw new Error(`zip: 中央ディレクトリが壊れている（${k} 件目）`);
    const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
    const e = { name: '', method, csize: cd.readUInt32LE(p + 20), usize: cd.readUInt32LE(p + 24), crc, disk: cd.readUInt16LE(p + 34), lh: cd.readUInt32LE(p + 42), encrypted: (flags & 1) === 1 };
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    e.name = cd.subarray(p + 46, p + 46 + nlen).toString('utf8');
    applyZip64(cd.subarray(p + 46 + nlen, p + 46 + nlen + xlen), e);
    p += 46 + nlen + xlen + clen;
    if (e.name.endsWith('/')) continue;
    e.off = reader.diskOffset(e.disk, e.lh);
    out.push(e);
  }
  return out;
}

/** 1 件を取り出す（Buffer）。CRC-32 が合わなければ例外（落とし損ないの検知） */
export function zipRead(reader, e) {
  if (e.encrypted) throw new Error('zip: 暗号化は未対応: ' + e.name);
  const lh = reader.readAt(e.off, 30);
  if (lh.readUInt32LE(0) !== SIG.LOC) throw new Error('zip: ローカルヘッダが壊れている: ' + e.name);
  const start = e.off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const raw = reader.readAt(start, e.csize);
  let data;
  if (e.method === 0) data = raw;
  else if (e.method === 8) data = zlib.inflateRawSync(raw);
  else throw new Error(`zip: 未対応の圧縮 ${e.method}: ${e.name}`);
  if (data.length !== e.usize) throw new Error(`zip: 展開後の大きさが合わない: ${e.name}（${data.length} ≠ ${e.usize}）`);
  if (crc32(data) !== e.crc) throw new Error(`zip: CRC が合わない（落とし損ないか壊れている）: ${e.name}`);
  return data;
}

/** ファイル名（拡張子の前）だけ: `FSD50K.eval_audio/12345.wav` → `12345` */
export const stemOfEntry = name => name.split('/').pop().replace(/\.[^.]+$/, '');

/**
 * 一覧から「幹が ids に入っている WAV」を選ぶ → [{ entry, id }]（ids の順ではなく zip の順）。
 * ids は文字列（Freesound ID）。拡張子は .wav だけ（FSD50K の音声は WAV）。
 */
export function pickEntriesById(entries, ids, { ext = /\.wav$/i } = {}) {
  const want = new Set(ids.map(String));
  return entries.filter(e => ext.test(e.name) && want.has(stemOfEntry(e.name))).map(e => ({ entry: e, id: stemOfEntry(e.name) }));
}
