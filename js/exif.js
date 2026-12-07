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
            else if (tag === 0xA405) out.f35 = type === 3 ? u16(val) : u32(val);
            else if (tag === 0x920A) { const q = u32(val); out.focalMM = u32(q) / u32(q + 4); }
            else if (tag === 0x0110 && depth === 0) { /* modelo */ }
          }
        };
        readIFD(u32(4), 0);
        return out;
      }
      o += 2 + len;
    }
  } catch (e) { /* sin EXIF */ }
  return {};
};
