// Lectura mínima de EXIF: focal equivalente 35 mm (0xA405) y focal real (0x920A)
self.readExifFocal = async (blob) => {
  try {
    const buf = await blob.slice(0, 256 * 1024).arrayBuffer(), dv = new DataView(buf);
    if (dv.getUint16(0) !== 0xFFD8) return {};
    let o = 2;
    while (o < dv.byteLength - 4) {
      const marker = dv.getUint16(o), len = dv.getUint16(o + 2);
      if (marker === 0xFFE1 && dv.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = dv.getUint16(t) === 0x4949;
        const u16 = (p) => dv.getUint16(t + p, le), u32 = (p) => dv.getUint32(t + p, le);
        const out = {};
        const readIFD = (p, depth) => {
          const n = u16(p);
          for (let i = 0; i < n; i++) {
            const e = p + 2 + i * 12, tag = u16(e), type = u16(e + 2), val = e + 8;
            if (tag === 0x8769 && depth === 0) readIFD(u32(val), 1);
            else if (tag === 0x8825 && depth === 0) readGPS(u32(val));
            else if (tag === 0xA405) out.f35 = type === 3 ? u16(val) : u32(val);
            else if (tag === 0x920A) { const q = u32(val); out.focalMM = u32(q) / u32(q + 4); }
            else if (tag === 0x0110 && depth === 0) { /* modelo */ }
          }
        };
        const rat = (q) => u32(q) / (u32(q + 4) || 1);
        const readGPS = (p) => {
          const n = u16(p), g = {};
          for (let i = 0; i < n; i++) {
            const e = p + 2 + i * 12, tag = u16(e), val = e + 8;
            if (tag === 1 || tag === 3) g[tag] = String.fromCharCode(dv.getUint8(t + val));
            else if (tag === 2 || tag === 4) { const q = u32(val); g[tag] = rat(q) + rat(q + 8) / 60 + rat(q + 16) / 3600; }
            else if (tag === 5) g[5] = dv.getUint8(t + val);
            else if (tag === 6) g[6] = rat(u32(val));
            else if (tag === 0x1F) g[31] = rat(u32(val));
          }
          if (g[2] != null && g[4] != null) out.gps = { lat: g[1] === 'S' ? -g[2] : g[2], lon: g[3] === 'W' ? -g[4] : g[4],
            alt: g[6] != null ? (g[5] === 1 ? -g[6] : g[6]) : null, acc: g[31] || 10 };
        };
        readIFD(u32(4), 0);
        return out;
      }
      o += 2 + len;
    }
  } catch (e) { /* sin EXIF */ }
  return {};
};
