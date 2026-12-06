// 압축 엔진: 외부 라이브러리 없이 ZIP / TAR / GZIP 을 읽고 씁니다.
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

export const clean = p => String(p).replace(/\\/g, '/').split('/').filter(x => x && x !== '.' && x !== '..').join('/');

/* ---------- CRC32 ---------- */
const CT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })();
export function crc32(u) { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CT[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 }

/* ---------- 스트림 압축/해제 ---------- */
async function pipe(u8, stream) {
  const w = stream.writable.getWriter();
  w.write(u8).catch(() => {}); w.close().catch(() => {});
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}
export const deflate = u => pipe(u, new CompressionStream('deflate-raw'));
export const inflate = u => pipe(u, new DecompressionStream('deflate-raw'));
export const gzip = u => pipe(u, new CompressionStream('gzip'));
export const gunzip = u => pipe(u, new DecompressionStream('gzip'));

/* ---------- 형식 판별 ---------- */
export function sniff(u) {
  const b = (...a) => a.every((v, i) => u[i] === v);
  if (b(0x50, 0x4B, 3, 4) || b(0x50, 0x4B, 5, 6)) return 'zip';
  if (b(0x1f, 0x8b)) return 'gzip';
  if (b(0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C)) return '7z';
  if (b(0x52, 0x61, 0x72, 0x21)) return 'rar';
  if (b(0x42, 0x5A, 0x68)) return 'bz2';
  if (b(0xFD, 0x37, 0x7A, 0x58, 0x5A, 0)) return 'xz';
  if (u.length >= 512 && dec.decode(u.subarray(257, 262)) === 'ustar') return 'tar';
  return 'unknown';
}

/* ---------- ZIP 쓰기 ---------- */
function dosStamp(ms) {
  const d = new Date(ms || Date.now()), y = Math.max(1980, d.getFullYear());
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
export async function zipFile(name, u, useDef, mtime) {
  const crc = crc32(u); let payload = u, method = 0;
  if (useDef && u.length > 0) { const c = await deflate(u); if (c.length < u.length) { payload = c; method = 8 } }
  return { name, payload, method, crc, csize: payload.length, usize: u.length, mtime };
}
export function buildZip(files) {
  const parts = [], cd = []; let off = 0;
  for (const f of files) {
    const nb = enc.encode(f.name), st = dosStamp(f.mtime);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, f.method, true);
    lh.setUint16(10, st.time, true); lh.setUint16(12, st.date, true); lh.setUint32(14, f.crc, true); lh.setUint32(18, f.csize, true); lh.setUint32(22, f.usize, true); lh.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(lh.buffer), nb, f.payload);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, f.method, true);
    c.setUint16(12, st.time, true); c.setUint16(14, st.date, true); c.setUint32(16, f.crc, true); c.setUint32(20, f.csize, true); c.setUint32(24, f.usize, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    cd.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + f.csize;
  }
  let cds = 0; for (const x of cd) cds += x.length;
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cds, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...cd, new Uint8Array(e.buffer)], { type: 'application/zip' });
}

/* ---------- ZIP 읽기 ---------- */
function decodeName(b, flags) {
  if (flags & 0x800) return dec.decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) } catch (_) {
    try { return new TextDecoder('euc-kr').decode(b) } catch (e) { return new TextDecoder('latin1').decode(b) }
  }
}
const dosToDate = (date, time) => new Date((date >> 9) + 1980, ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2).getTime();
export function parseZip(ab) {
  const u8 = new Uint8Array(ab), dv = new DataView(ab); let e = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) { if (dv.getUint32(i, true) === 0x06054b50) { e = i; break } }
  if (e < 0) throw new Error('ZIP 형식이 아니거나 손상된 파일입니다');
  const count = dv.getUint16(e + 10, true), cdOff = dv.getUint32(e + 16, true);
  if (count === 0xFFFF || cdOff === 0xFFFFFFFF) throw new Error('4GB가 넘는 ZIP64 형식은 지원하지 않습니다');
  const out = []; let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('목록 정보가 손상되었습니다');
    const flags = dv.getUint16(p + 8, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const name = decodeName(u8.subarray(p + 46, p + 46 + nl), flags);
    out.push({ path: clean(name), isDir: name.endsWith('/'), enc: !!(flags & 1), method: dv.getUint16(p + 10, true), mtime: dosToDate(dv.getUint16(p + 14, true), dv.getUint16(p + 12, true)), crc: dv.getUint32(p + 16, true), csize: dv.getUint32(p + 20, true), size: dv.getUint32(p + 24, true), lho: dv.getUint32(p + 42, true) });
    p += 46 + nl + xl + cl;
  }
  return out;
}
export async function extractZip(ab, e) {
  if (e.enc) throw new Error('암호가 걸린 항목입니다');
  const dv = new DataView(ab), s = e.lho + 30 + dv.getUint16(e.lho + 26, true) + dv.getUint16(e.lho + 28, true);
  const raw = new Uint8Array(ab, s, e.csize);
  let d;
  if (e.method === 0) d = raw; else if (e.method === 8) d = await inflate(raw); else throw new Error('지원하지 않는 압축 방식입니다(' + e.method + ')');
  if (crc32(d) !== e.crc) throw new Error('데이터가 손상되었습니다(CRC 불일치)');
  return d;
}

/* ---------- TAR 쓰기 ---------- */
function tarHeader(name, size, mtime, type) {
  const b = new Uint8Array(512);
  const w = (s, off, len) => b.set(enc.encode(s).subarray(0, len), off);
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  w(name, 0, 100); w('0000644\0', 100, 8); w('0000000\0', 108, 8); w('0000000\0', 116, 8);
  w(oct(size, 12), 124, 12); w(oct(Math.floor((mtime || Date.now()) / 1000), 12), 136, 12);
  b.fill(32, 148, 156); b[156] = type.charCodeAt(0); w('ustar\0', 257, 6); w('00', 263, 2);
  let sum = 0; for (let i = 0; i < 512; i++) sum += b[i];
  w(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return b;
}
function paxRecord(key, val) {
  const body = ' ' + key + '=' + val + '\n', l = enc.encode(body).length;
  let n = l + String(l).length; if (String(n).length !== String(l).length) n = l + String(n).length;
  return enc.encode(n + body);
}
const pad512 = n => new Uint8Array((512 - (n % 512)) % 512);
export function buildTar(items) { // [{path,data,mtime}]
  const parts = [];
  for (const it of items) {
    const nb = enc.encode(it.path);
    if (nb.length > 100) {
      const rec = paxRecord('path', it.path);
      parts.push(tarHeader('PaxHeader/' + it.path.slice(0, 40), rec.length, it.mtime, 'x'), rec, pad512(rec.length));
    }
    parts.push(tarHeader(it.path, it.data.length, it.mtime, '0'), it.data, pad512(it.data.length));
  }
  parts.push(new Uint8Array(1024));
  return new Blob(parts, { type: 'application/x-tar' });
}

/* ---------- TAR 읽기 ---------- */
function parsePax(d) {
  const out = {}; let i = 0;
  while (i < d.length) {
    let sp = i; while (sp < d.length && d[sp] !== 32) sp++;
    const len = parseInt(dec.decode(d.subarray(i, sp)), 10); if (!len) break;
    const rec = dec.decode(d.subarray(sp + 1, i + len)).replace(/\n$/, ''), eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}
export function parseTar(u8) {
  let p = 0, longName = null, pax = {}; const out = [];
  while (p + 512 <= u8.length) {
    const h = u8.subarray(p, p + 512);
    if (h.every(x => x === 0)) break;
    const str = (o, l) => { let e = o; while (e < o + l && h[e]) e++; return dec.decode(h.subarray(o, e)) };
    let name = str(0, 100);
    const type = h[156] ? String.fromCharCode(h[156]) : '0';
    let size;
    if (h[124] & 0x80) { size = 0; for (let i = 125; i < 136; i++) size = size * 256 + h[i] } else size = parseInt(str(124, 12).trim() || '0', 8);
    const mtime = parseInt(str(136, 12).trim() || '0', 8) * 1000;
    if (str(257, 5) === 'ustar') { const pre = str(345, 155); if (pre) name = pre + '/' + name }
    p += 512;
    const data = u8.subarray(p, p + size); p += Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = dec.decode(data).replace(/\0+$/, ''); continue }
    if (type === 'x') { pax = parsePax(data); continue }
    if (type === 'g') continue;
    if (pax.path) name = pax.path; else if (longName) name = longName;
    longName = null; pax = {};
    if (type === '0' || type === '7' || type === '5') out.push({ path: clean(name), isDir: type === '5' || name.endsWith('/'), size, mtime, data });
  }
  return out;
}
