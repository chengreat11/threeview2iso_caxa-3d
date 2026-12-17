// 极简光栅画布：多边面填充、折线、圆、矩形、5x7 点阵文字（仅 ASCII）。
// 不依赖 canvas，纯 JS，Windows 零原生依赖。

export function createCanvas(w, h, bg = [255, 255, 255]) {
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const data = new Uint8ClampedArray(w * h * 3);
  const [r, g, b] = bg;
  for (let i = 0; i < w * h; i++) {
    data[i * 3] = r;
    data[i * 3 + 1] = g;
    data[i * 3 + 2] = b;
  }
  return { w, h, data };
}

export function setPx(cv, x, y, rgb) {
  x |= 0;
  y |= 0;
  if (x < 0 || y < 0 || x >= cv.w || y >= cv.h) return;
  const i = (y * cv.w + x) * 3;
  cv.data[i] = rgb[0];
  cv.data[i + 1] = rgb[1];
  cv.data[i + 2] = rgb[2];
}

export function getPx(cv, x, y) {
  const i = (y * cv.w + x) * 3;
  return [cv.data[i], cv.data[i + 1], cv.data[i + 2]];
}

export function drawLine(cv, x0, y0, x1, y1, rgb, thick = 1) {
  x0 = Math.round(x0);
  y0 = Math.round(y0);
  x1 = Math.round(x1);
  y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  const half = Math.floor(thick / 2);
  for (;;) {
    for (let oy = -half; oy <= half; oy++) for (let ox = -half; ox <= half; ox++) setPx(cv, x0 + ox, y0 + oy, rgb);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
  }
}

export function drawRect(cv, x0, y0, x1, y1, rgb, thick = 1) {
  drawLine(cv, x0, y0, x1, y0, rgb, thick);
  drawLine(cv, x1, y0, x1, y1, rgb, thick);
  drawLine(cv, x1, y1, x0, y1, rgb, thick);
  drawLine(cv, x0, y1, x0, y0, rgb, thick);
}

export function drawCircle(cv, cx, cy, r, rgb, thick = 1) {
  const n = Math.max(48, Math.min(720, Math.ceil(2 * Math.PI * r * 1.5)));
  let px = cx + r;
  let py = cy;
  for (let k = 1; k <= n; k++) {
    const a = (k / n) * Math.PI * 2;
    const x = cx + r * Math.cos(a);
    const y = cy + r * Math.sin(a);
    drawLine(cv, px, py, x, y, rgb, thick);
    px = x;
    py = y;
  }
}

// 扫描线填充（奇偶规则）
export function fillPolygon(cv, pts, rgb, buf, id) {
  if (!pts || pts.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(cv.h - 1, Math.ceil(maxY));
  const n = pts.length;
  const xs = [];
  for (let y = y0; y <= y1; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (a[1] === b[1]) continue;
      if ((sy >= a[1] && sy < b[1]) || (sy >= b[1] && sy < a[1])) {
        xs.push(a[0] + ((sy - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      let xa = Math.round(xs[i]);
      let xb = Math.round(xs[i + 1]);
      if (xa > xb) {
        const t = xa;
        xa = xb;
        xb = t;
      }
      if (xa < 0) xa = 0;
      if (xb > cv.w - 1) xb = cv.w - 1;
      for (let x = xa; x <= xb; x++) {
        setPx(cv, x, y, rgb);
        if (buf) buf[y * cv.w + x] = id;
      }
    }
  }
}

const GLYPHS = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

export function drawText(cv, str, x, y, scale, rgb) {
  let cx = x;
  for (const ch of String(str).toUpperCase()) {
    const g = GLYPHS[ch];
    if (!g) {
      cx += 6 * scale;
      continue;
    }
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (g[r][c] !== '1') continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            setPx(cv, cx + c * scale + dx, y + r * scale + dy, rgb);
          }
        }
      }
    }
    cx += 6 * scale;
  }
  return cx;
}

// 把掩膜叠加到画布上（可给单色或按原墨迹着色）
export function blitMask(cv, mask, x0, y0, color, alpha = 1) {
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      if (!mask.data[y * mask.w + x]) continue;
      const px = x0 + x;
      const py = y0 + y;
      if (alpha >= 1) {
        setPx(cv, px, py, color);
      } else {
        const i = (py * cv.w + px) * 3;
        cv.data[i] = Math.round(cv.data[i] * (1 - alpha) + color[0] * alpha);
        cv.data[i + 1] = Math.round(cv.data[i + 1] * (1 - alpha) + color[1] * alpha);
        cv.data[i + 2] = Math.round(cv.data[i + 2] * (1 - alpha) + color[2] * alpha);
      }
    }
  }
}
