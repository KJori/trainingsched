// Builds small synthetic FIT files and zips for the tests (made-up data, no real recordings).
import zlib from "node:zlib";

const FIT_EPOCH = 631065600;
export function makeFit({ startUnix = 1800000000, seconds = 1800, sport = 1, hr = (t) => 130 + Math.round(20 * Math.sin(t / 120)), power = null, speed = 3 } = {}) {
  const parts = [];
  const t0 = startUnix - FIT_EPOCH;
  // definition: local 0 = record(20): timestamp u32, heart_rate u8, distance u32, speed u16, power u16
  const recFields = [[253, 4, 0x86], [3, 1, 0x02], [5, 4, 0x86], [6, 2, 0x84], ...(power ? [[7, 2, 0x84]] : [])];
  parts.push(defMsg(0, 20, recFields));
  for (let t = 0; t <= seconds; t += 5) {
    const b = Buffer.alloc(1 + 4 + 1 + 4 + 2 + (power ? 2 : 0));
    let o = 0;
    b[o++] = 0x00;
    b.writeUInt32LE(t0 + t, o); o += 4;
    b[o++] = hr(t);
    b.writeUInt32LE(Math.round(t * speed * 100), o); o += 4;
    b.writeUInt16LE(Math.round(speed * 1000), o); o += 2;
    if (power) { b.writeUInt16LE(power(t), o); o += 2; }
    parts.push(b);
  }
  // a compressed-timestamp record (local 0, offset) to exercise that path
  const last = t0 + seconds;
  const ct = Buffer.alloc(1 + 4 + 1 + 4 + 2 + (power ? 2 : 0));
  ct[0] = 0x80 | (0 << 5) | ((last + 3) & 0x1f);
  ct.writeUInt32LE(0xffffffff, 1); // timestamp field invalid → compressed one is used
  ct[5] = 120; ct.writeUInt32LE(Math.round((seconds + 3) * speed * 100), 6); ct.writeUInt16LE(Math.round(speed * 1000), 10);
  if (power) ct.writeUInt16LE(100, 12);
  parts.push(ct);
  // session(18): sport enum, total_elapsed u32 (ms), total_timer u32 (ms), total_distance u32 (cm)
  parts.push(defMsg(1, 18, [[5, 1, 0x00], [7, 4, 0x86], [8, 4, 0x86], [9, 4, 0x86]]));
  const s = Buffer.alloc(14); s[0] = 0x01; s[1] = sport; s.writeUInt32LE(seconds * 1000, 2); s.writeUInt32LE(seconds * 1000, 6); s.writeUInt32LE(Math.round(seconds * speed * 100), 10);
  parts.push(s);
  const data = Buffer.concat(parts);
  const head = Buffer.alloc(14);
  head[0] = 14; head[1] = 0x20; head.writeUInt16LE(2100, 2); head.writeUInt32LE(data.length, 4); head.write(".FIT", 8, "ascii");
  return Buffer.concat([head, data, Buffer.alloc(2)]);
}
function defMsg(local, global, fields) {
  const b = Buffer.alloc(6 + fields.length * 3);
  b[0] = 0x40 | local; b[1] = 0; b[2] = 0; b.writeUInt16LE(global, 3); b[5] = fields.length;
  fields.forEach(([n, size, base], i) => { b[6 + i * 3] = n; b[7 + i * 3] = size; b[8 + i * 3] = base; });
  return b;
}
// A one-file zip, the way Garmin sends originals: deflated, sizes in the central directory.
export function zipOne(name, data) {
  const comp = zlib.deflateRawSync(data), nm = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 6); local.writeUInt16LE(8, 8);
  local.writeUInt16LE(nm.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nm.length, 28); cd.writeUInt32LE(0, 42);
  const body = Buffer.concat([local, nm, comp]);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nm.length, 12); eocd.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, cd, nm, eocd]);
}
