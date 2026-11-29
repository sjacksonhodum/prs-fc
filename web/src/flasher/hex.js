// Intel HEX parser -> contiguous memory segments.
export function parseHex(textContent) {
  const bytes = new Map();
  let base = 0;
  let start = null;
  const lines = textContent.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].trim();
    if (!line) continue;
    if (line[0] !== ':') throw new Error(`Line ${n + 1}: missing ':'`);
    const rec = new Uint8Array(line.slice(1).match(/../g).map((x) => parseInt(x, 16)));
    const len = rec[0];
    if (rec.length !== len + 5) throw new Error(`Line ${n + 1}: bad length`);
    let sum = 0;
    for (const b of rec) sum = (sum + b) & 0xff;
    if (sum !== 0) throw new Error(`Line ${n + 1}: checksum mismatch`);
    const addr = (rec[1] << 8) | rec[2];
    const type = rec[3];
    const data = rec.subarray(4, 4 + len);
    if (type === 0) {
      for (let i = 0; i < len; i++) bytes.set(base + addr + i, data[i]);
    } else if (type === 1) break;
    else if (type === 2) base = ((data[0] << 8) | data[1]) << 4;
    else if (type === 4) base = (((data[0] << 8) | data[1]) << 16) >>> 0;
    else if (type === 5) start = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
  }
  if (!bytes.size) throw new Error('No data records');
  const addrs = [...bytes.keys()].sort((a, b) => a - b);
  const segments = [];
  let segStart = addrs[0];
  let prev = addrs[0];
  const flush = (end) => {
    const d = new Uint8Array(end - segStart + 1);
    for (let a = segStart; a <= end; a++) d[a - segStart] = bytes.get(a);
    segments.push({ address: segStart, data: d });
  };
  for (let i = 1; i < addrs.length; i++) {
    if (addrs[i] !== prev + 1) {
      flush(prev);
      segStart = addrs[i];
    }
    prev = addrs[i];
  }
  flush(prev);
  return { segments, start, size: bytes.size };
}

// PlatformIO's firmware.bin ends with a 16-byte DFU suffix ("UFD" signature,
// length 16, CRC). It is metadata for dfu-util, not part of the image.
export function stripDfuSuffix(bytes) {
  const n = bytes.length;
  if (n > 16 && bytes[n - 8] === 0x55 && bytes[n - 7] === 0x46 && bytes[n - 6] === 0x44 && bytes[n - 5] === 16) return bytes.subarray(0, n - 16);
  return bytes;
}

export function binToImage(buffer, address = 0x08000000) {
  const data = stripDfuSuffix(new Uint8Array(buffer));
  return { segments: [{ address, data }], start: null, size: data.length };
}

export async function sha256(segments) {
  const total = segments.reduce((n, s) => n + s.data.length, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const s of segments) {
    all.set(s.data, o);
    o += s.data.length;
  }
  const d = await crypto.subtle.digest('SHA-256', all);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
