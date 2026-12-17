// 读图结果诊断图：灰度底图 + 视图框（按角色着色）+ 圆特征 + 图例。
import { createCanvas, setPx, drawRect, drawCircle, drawText } from '../core/raster.js';

const ROLE_COLOR = {
  front: [0, 150, 0],
  top: [30, 90, 220],
  side: [220, 120, 0],
  extra: [170, 0, 200],
};
const ROLE_TAG = { front: 'F FRONT', top: 'T TOP', side: 'S SIDE', extra: 'E EXTRA' };

export function renderReadingPng(analysis, w, h, gray) {
  const cv = createCanvas(w, h, [255, 255, 255]);
  for (let i = 0; i < w * h; i++) {
    const g = gray ? gray[i] : 255;
    cv.data[i * 3] = g;
    cv.data[i * 3 + 1] = g;
    cv.data[i * 3 + 2] = g;
  }
  const items = [];
  for (const role of ['front', 'top', 'side']) {
    const v = analysis.views[role];
    if (v) items.push({ role, bbox: v.bbox, circles: v.circles || [], section: v.section });
  }
  for (const e of analysis.extras || []) {
    items.push({ role: 'extra', bbox: e.bbox, circles: e.circles || [], section: e.section });
  }
  for (const it of items) {
    const col = ROLE_COLOR[it.role];
    const b = it.bbox;
    drawRect(cv, b.x0, b.y0, b.x1, b.y1, col, 3);
    let tag = ROLE_TAG[it.role];
    if (it.section && it.section.type && it.section.type !== 'none') tag += ` SEC:${it.section.type.toUpperCase()}`;
    drawText(cv, tag, Math.min(b.x0 + 4, w - tag.length * 12), Math.max(2, b.y0 - 16), 2, col);
    for (const c of it.circles || []) {
      drawCircle(cv, c.cxGlobal, c.cyGlobal, c.r, [220, 0, 130], 2);
    }
  }
  // 图例
  const parts = ['F FRONT', 'T TOP', 'S SIDE', 'E EXTRA', 'O CIRCLE'];
  const colors = [ROLE_COLOR.front, ROLE_COLOR.top, ROLE_COLOR.side, ROLE_COLOR.extra, [220, 0, 130]];
  let x = 8;
  const y = h - 16;
  parts.forEach((p, i) => {
    drawText(cv, p, x, y, 2, colors[i]);
    x += p.length * 12 + 14;
  });
  return cv;
}

// 把若干掩膜拼成一张颜色图（调试用）：按 0..255 灰度输出
export function renderMaskPng(mask, color = [0, 0, 0]) {
  const cv = createCanvas(mask.w, mask.h, [255, 255, 255]);
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      if (mask.data[y * mask.w + x]) setPx(cv, x, y, color);
    }
  }
  return cv;
}
