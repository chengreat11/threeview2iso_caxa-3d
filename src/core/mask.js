// 二值掩膜基础算子（1 = 有墨迹/材料）。纯 JS，正方形结构元、可分离实现。
export function createMask(w, h, fill = 0) {
  w = Math.max(1, w | 0);
  h = Math.max(1, h | 0);
  return { w, h, data: new Uint8Array(w * h).fill(fill) };
}

export function cloneMask(m) {
  return { w: m.w, h: m.h, data: m.data.slice() };
}

export function maskCount(m) {
  let c = 0;
  for (let i = 0; i < m.data.length; i++) if (m.data[i]) c++;
  return c;
}

export function bbox(m, rect) {
  const x0 = rect ? rect[0] : 0;
  const y0 = rect ? rect[1] : 0;
  const x1 = rect ? rect[2] : m.w - 1;
  const y1 = rect ? rect[3] : m.h - 1;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  for (let y = y0; y <= y1; y++) {
    const row = y * m.w;
    for (let x = x0; x <= x1; x++) {
      if (m.data[row + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x0: minX, y0: minY, x1: maxX, y1: maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export function crop(m, x0, y0, w, h) {
  const out = createMask(w, h);
  for (let y = 0; y < h; y++) {
    const sy = y0 + y;
    if (sy < 0 || sy >= m.h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x0 + x;
      if (sx < 0 || sx >= m.w) continue;
      out.data[y * w + x] = m.data[sy * m.w + sx];
    }
  }
  return out;
}

// 可分离方形膨胀（滑动计数）
export function dilate(m, r) {
  if (r <= 0) return cloneMask(m);
  const { w, h } = m;
  const tmp = createMask(w, h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let cnt = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) if (m.data[row + x]) cnt++;
    for (let x = 0; x < w; x++) {
      tmp.data[row + x] = cnt > 0 ? 1 : 0;
      const out = x - r;
      const inn = x + r + 1;
      if (out >= 0 && m.data[row + out]) cnt--;
      if (inn < w && m.data[row + inn]) cnt++;
    }
  }
  const out = createMask(w, h);
  for (let x = 0; x < w; x++) {
    let cnt = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) if (tmp.data[y * w + x]) cnt++;
    for (let y = 0; y < h; y++) {
      out.data[y * w + x] = cnt > 0 ? 1 : 0;
      const o = y - r;
      const i2 = y + r + 1;
      if (o >= 0 && tmp.data[o * w + x]) cnt--;
      if (i2 < h && tmp.data[i2 * w + x]) cnt++;
    }
  }
  return out;
}

export function erode(m, r) {
  if (r <= 0) return cloneMask(m);
  const inv = invert(m);
  const d = dilate(inv, r);
  return invert(d);
}

export function open(m, r) {
  return dilate(erode(m, r), r);
}

export function close(m, r) {
  return erode(dilate(m, r), r);
}

export function invert(m) {
  const out = createMask(m.w, m.h);
  for (let i = 0; i < m.data.length; i++) out.data[i] = m.data[i] ? 0 : 1;
  return out;
}

export function union(a, b) {
  const out = createMask(a.w, a.h);
  for (let i = 0; i < out.data.length; i++) out.data[i] = a.data[i] || b.data[i] ? 1 : 0;
  return out;
}

export function intersect(a, b) {
  const out = createMask(a.w, a.h);
  for (let i = 0; i < out.data.length; i++) out.data[i] = a.data[i] && b.data[i] ? 1 : 0;
  return out;
}

export function subtract(a, b) {
  const out = createMask(a.w, a.h);
  for (let i = 0; i < out.data.length; i++) out.data[i] = a.data[i] && !b.data[i] ? 1 : 0;
  return out;
}

// 连通域标记（conn = 8 或 4），返回 labels(Int32Array, 1..n) 与各域统计
export function label(m, conn = 8) {
  const { w, h } = m;
  const labels = new Int32Array(w * h);
  let next = 0;
  const stats = [];
  const stack = new Int32Array(w * h);
  const dx8 = [1, -1, 0, 0, 1, 1, -1, -1];
  const dy8 = [0, 0, 1, -1, 1, -1, 1, -1];
  const nDir = conn === 8 ? 8 : 4;
  for (let i = 0; i < w * h; i++) {
    if (!m.data[i] || labels[i]) continue;
    next++;
    let sp = 0;
    stack[sp++] = i;
    labels[i] = next;
    let area = 0;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    let sx = 0;
    let sy = 0;
    while (sp > 0) {
      const p = stack[--sp];
      const px = p % w;
      const py = (p / w) | 0;
      area++;
      sx += px;
      sy += py;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      for (let d = 0; d < nDir; d++) {
        const nx = px + dx8[d];
        const ny = py + dy8[d];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (m.data[q] && !labels[q]) {
          labels[q] = next;
          stack[sp++] = q;
        }
      }
    }
    stats.push({
      id: next,
      area,
      x0: minX,
      y0: minY,
      x1: maxX,
      y1: maxY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      cx: sx / area,
      cy: sy / area,
    });
  }
  return { labels, n: next, stats };
}

// 填充封闭区域：线框图 → 实心剪影（与图像边界连通的背景不算内部）
export function fillEnclosed(mask) {
  const { w, h } = mask;
  const bg = invert(mask);
  const { labels, n } = label(bg, 4);
  const touchesBorder = new Uint8Array(n + 1);
  for (let x = 0; x < w; x++) {
    const t = labels[x];
    if (t) touchesBorder[t] = 1;
    const b = labels[(h - 1) * w + x];
    if (b) touchesBorder[b] = 1;
  }
  for (let y = 0; y < h; y++) {
    const l = labels[y * w];
    if (l) touchesBorder[l] = 1;
    const r = labels[y * w + w - 1];
    if (r) touchesBorder[r] = 1;
  }
  const out = createMask(w, h);
  for (let i = 0; i < w * h; i++) {
    if (mask.data[i]) out.data[i] = 1;
    else if (labels[i] && !touchesBorder[labels[i]]) out.data[i] = 1;
  }
  return out;
}

// Otsu 阈值
export function otsu(gray) {
  const hist = new Float64Array(256);
  const n = gray.length;
  for (let i = 0; i < n; i++) hist[gray[i]]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) {
      bestVar = v;
      best = t;
    }
  }
  return best;
}

export function rowProfile(m) {
  const p = new Int32Array(m.h);
  for (let y = 0; y < m.h; y++) {
    let c = 0;
    const row = y * m.w;
    for (let x = 0; x < m.w; x++) if (m.data[row + x]) c++;
    p[y] = c;
  }
  return p;
}

export function columnProfile(m) {
  const p = new Int32Array(m.w);
  for (let y = 0; y < m.h; y++) {
    const row = y * m.w;
    for (let x = 0; x < m.w; x++) if (m.data[row + x]) p[x]++;
  }
  return p;
}
