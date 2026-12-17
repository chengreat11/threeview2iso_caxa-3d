// 图像读写：PNG 用 pngjs，JPEG 用 jpeg-js（纯 JS，无原生依赖）。
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

export function readImage(file) {
  const buf = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  let w;
  let h;
  let rgba;
  if (ext === '.png') {
    const png = PNG.sync.read(buf);
    w = png.width;
    h = png.height;
    rgba = png.data;
  } else if (ext === '.jpg' || ext === '.jpeg') {
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 2048 });
    w = img.width;
    h = img.height;
    rgba = img.data;
  } else {
    throw new Error(`不支持的图像格式: ${ext}（支持 .png/.jpg/.jpeg；DXF 请走 io/ 扩展）`);
  }
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // 透明像素当白纸
    gray[i] = Math.round(a === 0 ? 255 : (lum * a + 255 * (255 - a)) / 255);
  }
  return { w, h, gray, ext };
}

// 大图降采样：长边超过 maxSide 时按整数倍缩小（加快后续处理）。
export function downscale(img, maxSide = 2600) {
  const long = Math.max(img.w, img.h);
  if (long <= maxSide) return { ...img, scaleFactor: 1 };
  const f = Math.ceil(long / maxSide);
  const w = Math.floor(img.w / f);
  const h = Math.floor(img.h / f);
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let dy = 0; dy < f; dy++) {
        const sy = y * f + dy;
        if (sy >= img.h) break;
        for (let dx = 0; dx < f; dx++) {
          const sx = x * f + dx;
          if (sx >= img.w) break;
          s += img.gray[sy * img.w + sx];
          c++;
        }
      }
      gray[y * w + x] = Math.round(s / Math.max(1, c));
    }
  }
  return { w, h, gray, ext: img.ext, scaleFactor: f };
}

export function encodePNG(cv) {
  const png = new PNG({ width: cv.w, height: cv.h, colorType: 2 });
  for (let i = 0; i < cv.w * cv.h; i++) {
    png.data[i * 4] = cv.data[i * 3];
    png.data[i * 4 + 1] = cv.data[i * 3 + 1];
    png.data[i * 4 + 2] = cv.data[i * 3 + 2];
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
}

export function writePNG(file, cv) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePNG(cv));
  return file;
}
