// 输入层：把图纸文件读成「墨迹掩膜 + 元数据」。
// 目前实现光栅通路（PNG/JPG）。DXF 等矢量通路留作 io/ 目录下的扩展点：
//   新增 loadDxf(file) → 光栅化成同一张 ink mask，其余 reading 流程无需改动。
import path from 'node:path';
import { readImage, downscale } from '../core/image.js';
import { createMask, otsu, rowProfile, columnProfile } from '../core/mask.js';

export function binarize(gray, w, h) {
  const n = w * h;
  const build = (th) => {
    const mk = createMask(w, h);
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      if (gray[i] <= th) {
        mk.data[i] = 1;
        cnt++;
      }
    }
    return { mask: mk, ink: cnt };
  };
  let th = otsu(gray);
  let res = build(th);
  // 二值图 / 极端分布兜底：Otsu 可能落在 0，或图上几乎无墨迹
  if (res.ink < n * 5e-4 || res.ink > n * 0.75) {
    for (const cand of [128, 200, 64, 240, 16]) {
      const r2 = build(cand);
      if (r2.ink > n * 5e-4 && r2.ink < n * 0.75) {
        res = r2;
        th = cand;
        break;
      }
    }
  }
  let m = res.mask;
  let ink = res.ink;
  // 反相扫描件（白线黑底）自动翻转
  if (ink > 0.5 * n) {
    for (let i = 0; i < n; i++) m.data[i] = m.data[i] ? 0 : 1;
    ink = n - ink;
  }
  return { mask: m, threshold: th, inkRatio: ink / n };
}

// 去掉图框线：只认「贴着图纸边缘、且几乎贯通全幅」的长直线
export function stripFrame(mask, opts = {}) {
  const { w, h } = mask;
  const edgeBand = opts.edgeBand ?? 0.1;
  const rows = rowProfile(mask);
  const cols = columnProfile(mask);
  const rowThr = 0.55 * w;
  const colThr = 0.55 * h;
  const candRows = [];
  for (let y = 0; y < h; y++) {
    if (rows[y] >= rowThr && (y < h * edgeBand || y > h * (1 - edgeBand))) candRows.push(y);
  }
  const candCols = [];
  for (let x = 0; x < w; x++) {
    if (cols[x] >= colThr && (x < w * edgeBand || x > w * (1 - edgeBand))) candCols.push(x);
  }
  if (candRows.length < 2 || candCols.length < 2) {
    return { mask, frame: null, stripped: false };
  }
  const y0 = Math.min(...candRows);
  const y1 = Math.max(...candRows);
  const x0 = Math.min(...candCols);
  const x1 = Math.max(...candCols);
  if (x1 - x0 < w * 0.3 || y1 - y0 < h * 0.3) {
    return { mask, frame: null, stripped: false };
  }
  const out = createMask(w, h);
  for (let y = y0 + 2; y <= y1 - 2; y++) {
    if (y < 0 || y >= h) continue;
    for (let x = x0 + 2; x <= x1 - 2; x++) {
      if (x < 0 || x >= w) continue;
      out.data[y * w + x] = mask.data[y * w + x];
    }
  }
  for (const y of candRows) {
    const yy = Math.min(h - 1, Math.max(0, y));
    for (let x = 0; x < w; x++) out.data[yy * w + x] = 0;
  }
  for (const x of candCols) {
    const xx = Math.min(w - 1, Math.max(0, x));
    for (let y = 0; y < h; y++) out.data[y * w + xx] = 0;
  }
  return { mask: out, frame: { x0, y0, x1, y1 }, stripped: true };
}

// 读取图纸：图像 → 灰度 → 二值化 → 去图框
export function loadSheet(file, opts = {}) {
  const ext = path.extname(file).toLowerCase();
  if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') {
    throw new Error(`不支持的输入格式 ${ext}：目前支持 .png/.jpg/.jpeg（DXF 见 docs/架构.md 的 io 扩展点；DWG 请先另存 DXF）`);
  }
  let img = readImage(file);
  const notes = [];
  if (img.w * img.h > 6e6) {
    img = downscale(img, 2600);
    notes.push(`原图过大，已按 1/${img.scaleFactor} 降采样到 ${img.w}x${img.h}`);
  }
  const b = binarize(img.gray, img.w, img.h);
  const fr = stripFrame(b.mask, {});
  notes.push(`光栅通路：${img.w}x${img.h}，Otsu 阈值 ${b.threshold}${fr.stripped ? '，已去图框' : ''}`);
  return {
    file,
    w: img.w,
    h: img.h,
    gray: img.gray,
    ink: fr.mask,
    threshold: b.threshold,
    inkRatio: b.inkRatio,
    frame: fr.frame,
    frameStripped: fr.stripped,
    notes,
    source: { kind: 'raster', file, width: img.w, height: img.h },
  };
}
