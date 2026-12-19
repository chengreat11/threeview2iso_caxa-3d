// Minimal PNG encoder + BMP decoder (CAXA ExsportImage writes BMP bytes even with .png name).
// Adapted from caxa-dsh/caxa-studio/lib/png.js (local sibling project) for ESM.
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

export function encodePNG(width, height, rgb) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

export function bmpToPng(buf) {
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) throw new Error('not a BMP');
  const dataOff = buf.readUInt32LE(10);
  const hdrSize = buf.readUInt32LE(14);
  const w = buf.readInt32LE(18);
  const hRaw = buf.readInt32LE(22);
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  if (compression !== 0) throw new Error('compressed BMP not supported');
  const h = Math.abs(hRaw);
  const bottomUp = hRaw > 0;
  const stride = Math.floor((bpp * w + 31) / 32) * 4;
  const rgb = Buffer.alloc(w * h * 3);
  let palette = null;
  if (bpp <= 8) {
    let colors = buf.readUInt32LE(46);
    if (!colors) colors = 1 << bpp;
    const palOff = 14 + hdrSize;
    palette = Buffer.alloc(colors * 3);
    for (let i = 0; i < colors; i++) {
      const o = palOff + i * 4;
      if (o + 2 >= buf.length) break;
      palette[i * 3] = buf[o + 2];
      palette[i * 3 + 1] = buf[o + 1];
      palette[i * 3 + 2] = buf[o];
    }
  }
  const setPx = (d, r, g, b) => { rgb[d] = r; rgb[d + 1] = g; rgb[d + 2] = b; };
  for (let y = 0; y < h; y++) {
    const srcY = bottomUp ? h - 1 - y : y;
    const row = dataOff + srcY * stride;
    for (let x = 0; x < w; x++) {
      const d = (y * w + x) * 3;
      if (bpp === 24) {
        const o = row + x * 3;
        setPx(d, buf[o + 2], buf[o + 1], buf[o]);
      } else if (bpp === 32) {
        const o = row + x * 4;
        setPx(d, buf[o + 2], buf[o + 1], buf[o]);
      } else if (bpp === 8) {
        const idx = buf[row + x];
        setPx(d, palette[idx * 3], palette[idx * 3 + 1], palette[idx * 3 + 2]);
      } else if (bpp === 4) {
        const byte = buf[row + (x >> 1)];
        const idx = (x & 1) ? (byte & 0x0f) : (byte >> 4);
        setPx(d, palette[idx * 3], palette[idx * 3 + 1], palette[idx * 3 + 2]);
      } else if (bpp === 1) {
        const byte = buf[row + (x >> 3)];
        const idx = (byte >> (7 - (x & 7))) & 1;
        setPx(d, palette[idx * 3], palette[idx * 3 + 1], palette[idx * 3 + 2]);
      } else {
        throw new Error('unsupported BMP bit depth: ' + bpp);
      }
    }
  }
  return { png: encodePNG(w, h, rgb), width: w, height: h };
}

export function bmpBufferToPngBuffer(buf) {
  return bmpToPng(buf).png;
}
