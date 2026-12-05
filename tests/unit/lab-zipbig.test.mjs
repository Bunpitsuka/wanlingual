// 大きい zip（zip64・分割）の読み手 tests/lab/zipbig.mjs の単体テスト（ネット不要。2026-12-06）。
// (1) テストの中で組み立てる合成の zip（store、中央ディレクトリが zip64 の extra で位置とディスク番号を持つ形）を 3 枚のディスクに切って読む。
// (2) `zip` コマンドがあれば、本物の Info-ZIP の分割 zip64（`zip -s 64k -fz`）も作って読む（無ければ飛ばす）。本物のデータは使わない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sortZipParts, crc32, buffersReader, filesReader, readEnd, zipEntries, zipRead, pickEntriesById, stemOfEntry } from '../lab/zipbig.mjs';

const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

/**
 * 合成の分割 zip を組み立てる（store だけ）。files: [{ name, data }]。
 * 中央ディレクトリの項目は、4 バイトの位置を 0xffffffff・ディスク番号を 0xffff にして zip64 の extra（usize・csize・lh・disk）に本当の値を書く
 * （FSD50K の 6 GB の zip で 4 GB を超える位置の項目がこの形になる）。ディスクは cutAt の位置で切る。1 枚目の先頭に分割の印（PK 07 08）。
 */
function buildSplitZip(files, cutAt) {
  const chunks = [Buffer.from([0x50, 0x4b, 0x07, 0x08])];
  let pos = 4;
  const diskOf = p => { let d = 0; while (d < cutAt.length && p >= cutAt[d]) d++; return d; };
  const base = d => (d === 0 ? 0 : cutAt[d - 1]);
  const cen = [];
  for (const f of files) {
    const name = Buffer.from(f.name), crc = crc32(f.data);
    const lh = Buffer.concat([u32(0x04034b50), u16(45), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(f.data.length), u32(f.data.length), u16(name.length), u16(0), name]);
    const disk = diskOf(pos), off = pos - base(disk);
    chunks.push(lh, f.data);
    const extra = Buffer.concat([u16(0x0001), u16(28), u64(f.data.length), u64(f.data.length), u64(off), u32(disk)]);
    cen.push(Buffer.concat([u32(0x02014b50), u16(45), u16(45), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(0xffffffff), u32(0xffffffff), u16(name.length), u16(extra.length), u16(0), u16(0xffff), u16(0), u32(0), u32(0xffffffff), name, extra]));
    pos += lh.length + f.data.length;
  }
  const cdDisk = diskOf(pos), cdOff = pos - base(cdDisk);
  const cdBuf = Buffer.concat(cen);
  chunks.push(cdBuf); pos += cdBuf.length;
  const e64Disk = diskOf(pos), e64Off = pos - base(e64Disk);
  const eocd64 = Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(e64Disk), u32(cdDisk), u64(files.length), u64(files.length), u64(cdBuf.length), u64(cdOff)]);
  const loc = Buffer.concat([u32(0x07064b50), u32(e64Disk), u64(e64Off), u32(cutAt.length + 1)]);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0xffff), u16(0xffff), u16(0xffff), u16(0xffff), u32(0xffffffff), u32(0xffffffff), u16(0)]);
  chunks.push(eocd64, loc, eocd);
  const all = Buffer.concat(chunks);
  const parts = []; let prev = 0;
  for (const c of cutAt) { parts.push(all.subarray(prev, c)); prev = c; }
  parts.push(all.subarray(prev));
  return parts;
}

test('sortZipParts: .z01, .z02, … の番号順、最後に .zip。crc32 は既知の値', () => {
  assert.deepEqual(sortZipParts(['FSD50K.eval_audio.zip', 'FSD50K.eval_audio.z01']), ['FSD50K.eval_audio.z01', 'FSD50K.eval_audio.zip']);
  assert.deepEqual(sortZipParts(['a.z10', 'a.zip', 'a.z02', 'a.z01']), ['a.z01', 'a.z02', 'a.z10', 'a.zip']);
  assert.deepEqual(sortZipParts(['one.zip']), ['one.zip']);
  assert.equal(crc32(Buffer.from('hello')), 0x3610a686);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(stemOfEntry('FSD50K.eval_audio/12345.wav'), '12345');
  assert.equal(stemOfEntry('x/y/z.tar.gz'), 'z.tar');
});

test('合成の分割 zip64: 3 枚のディスクにまたがる項目も読める、位置とディスク番号は zip64 の extra から、CRC が合わなければ例外', () => {
  const files = [
    { name: 'FSD50K.eval_audio/100.wav', data: Buffer.from('RIFF' + 'a'.repeat(300)) },
    { name: 'FSD50K.eval_audio/200.wav', data: Buffer.from('RIFF' + 'b'.repeat(500)) },
    { name: 'FSD50K.eval_audio/300.wav', data: Buffer.from('RIFF' + 'c'.repeat(50)) },
    { name: 'FSD50K.eval_audio/notes.txt', data: Buffer.from('not a wav') },
  ];
  // 1 枚目は 1 本目の途中で切れ、2 枚目は 2 本目の途中（中央ディレクトリは 3 枚目）
  const parts = buildSplitZip(files, [150, 700]);
  assert.equal(parts.length, 3);
  assert.equal(parts[0].readUInt32LE(0), 0x08074b50, '1 枚目の先頭は分割の印');
  const r = buffersReader(parts);
  const end = readEnd(r);
  assert.equal(end.zip64, true); assert.equal(end.count, 4); assert.equal(end.cdDisk, 2);
  const es = zipEntries(r);
  assert.deepEqual(es.map(e => e.name), files.map(f => f.name));
  assert.deepEqual(es.map(e => e.disk), [0, 1, 2, 2], 'ディスク番号は zip64 の extra から');
  assert.deepEqual(es.map(e => e.lh), [4, es[1].off - 150, es[2].off - 700, es[3].off - 700], '位置はそのディスクの先頭から');
  assert.equal(es[0].lh, 4, '1 本目は分割の印の直後');
  for (let i = 0; i < files.length; i++) assert.ok(zipRead(r, es[i]).equals(files[i].data), files[i].name);
  // 幹（Freesound ID）で選ぶ。WAV だけ、zip の順
  const picked = pickEntriesById(es, [300, '100', '999']);
  assert.deepEqual(picked.map(p => p.id), ['100', '300']);
  assert.deepEqual(pickEntriesById(es, ['notes']), [], '.wav 以外は選ばない');
  // 1 バイト壊すと CRC で分かる
  const broken = parts.map(b => Buffer.from(b));
  broken[1][es[1].off + 60 - 150] ^= 0xff; // 2 本目のデータの中（2 枚目のディスク）
  assert.throws(() => zipRead(buffersReader(broken), zipEntries(buffersReader(broken))[1]), /CRC/);
  // 読む範囲が外れていれば例外
  assert.throws(() => r.readAt(r.total - 1, 2), /範囲/);
});

test('分割なしの普通の zip（zip64 でない）も同じ読み手で読める', () => {
  const data = Buffer.from('RIFFxyz'), name = Buffer.from('a.wav'), crc = crc32(data);
  const lh = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), name]);
  const cen = Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), name]);
  const cdOff = lh.length + data.length;
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(cen.length), u32(cdOff), u16(0)]);
  const r = buffersReader([Buffer.concat([lh, data, cen, eocd])]);
  assert.equal(readEnd(r).zip64, false);
  const es = zipEntries(r);
  assert.equal(es.length, 1); assert.equal(es[0].disk, 0); assert.equal(es[0].lh, 0);
  assert.ok(zipRead(r, es[0]).equals(data));
});

test('本物の Info-ZIP の分割 zip64（zip -s 64k -fz）を filesReader で読む（zip コマンドが無ければ飛ばす）', (t) => {
  let zipBin = null;
  try { execFileSync('zip', ['-v'], { stdio: 'ignore' }); zipBin = 'zip'; } catch { }
  if (!zipBin) { t.skip('zip コマンドが無い'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-zipbig-'));
  try {
    const src = path.join(dir, 'src'); fs.mkdirSync(src);
    const want = {};
    // 圧縮が効かない乱数と、効く繰り返しの両方。合計 64 KB の分割を何枚かまたぐ大きさ
    let seed = 12345; const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;
    for (let i = 1; i <= 4; i++) { const b = Buffer.alloc(40_000 * i); for (let k = 0; k < b.length; k++) b[k] = rnd() & 0xff; want[`src/${i}00.wav`] = b; fs.writeFileSync(path.join(src, `${i}00.wav`), b); }
    want['src/rep.wav'] = Buffer.from('RIFF' + 'z'.repeat(90_000)); fs.writeFileSync(path.join(src, 'rep.wav'), want['src/rep.wav']);
    execFileSync(zipBin, ['-q', '-s', '64k', '-fz', '-r', 'arc.zip', 'src'], { cwd: dir });
    const names = fs.readdirSync(dir).filter(n => /^arc\.(z\d+|zip)$/.test(n));
    assert.ok(names.length >= 3, '分割が 3 枚以上: ' + names.join(','));
    const r = filesReader(sortZipParts(names).map(n => path.join(dir, n)));
    try {
      assert.equal(readEnd(r).zip64, true);
      const es = zipEntries(r);
      assert.deepEqual(es.map(e => e.name).sort(), Object.keys(want).sort());
      for (const e of es) assert.ok(zipRead(r, e).equals(want[e.name]), e.name);
      assert.deepEqual(pickEntriesById(es, ['200', '400']).map(p => p.id).sort(), ['200', '400']);
    } finally { r.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
