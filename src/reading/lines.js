// 国标图线·线宽分离（GB/T 4457.4 / GB/T 17450）
//
// 线型 = 信息类型，线宽 = 信息等级：
//   粗实线（可见轮廓）→ 做剪影、做视图框；
//   细实线（尺寸线/尺寸界线/指引线/剖面线）→ 标注，不进剪影；
//   细虚线（不可见轮廓）→ 内部特征，不能当剪影；
//   细点画线（轴线/中心线/剖切线）→ 完全不是几何。
// 这里只做最可靠的一维：线宽（粗/细）。判据：
//   倒角距离变换 → 笔画中心线上的距离 ≈ 半宽 → 3x3 局部最大值滤波得到
//   「该像素所在笔画的半宽」→ 半宽 ≥ 1.5px（笔画宽 ≥ 3px）算粗实线。
// 双峰且粗线占比在 3%~97% 时才分开用，否则安全退回全墨迹（不丢线）。
import { createMask } from '../core/mask.js';

// 两趟倒角距离变换：每个墨迹像素到最近背景像素的距离
export function distanceToBackground(mask) {
  const { w, h } = mask;
  const INF = 1e6;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = mask.data[i] ? INF : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!mask.data[p]) continue;
      let v = d[p];
      if (x > 0) v = Math.min(v, d[p - 1] + 1);
      if (y > 0) v = Math.min(v, d[p - w] + 1);
      if (x > 0 && y > 0) v = Math.min(v, d[p - w - 1] + 1.4142);
      if (x < w - 1 && y > 0) v = Math.min(v, d[p - w + 1] + 1.4142);
      d[p] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const p = y * w + x;
      if (!mask.data[p]) continue;
      let v = d[p];
      if (x < w - 1) v = Math.min(v, d[p + 1] + 1);
      if (y < h - 1) v = Math.min(v, d[p + w] + 1);
      if (x < w - 1 && y < h - 1) v = Math.min(v, d[p + w + 1] + 1.4142);
      if (x > 0 && y < h - 1) v = Math.min(v, d[p + w - 1] + 1.4142);
      d[p] = v;
    }
  }
  return d;
}

// 局部最大值滤波（半径 r）：笔画边缘像素的距离很小，但邻域内必有中心线像素
function maxFilter(dist, w, h, r) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!dist[p]) continue;
      let m = 0;
      for (let dy = -r; dy <= r; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const v = dist[ny * w + nx];
          if (v > m) m = v;
        }
      }
      out[p] = m;
    }
  }
  return out;
}

/**
 * 线宽分离。返回 {thick, thin, bimodal, threshold, ink, thickRatio, histogram}
 *  - 双峰且粗线占比在 [minRatio, 1-minRatio] 内：thick=粗实线、thin=其余
 *  - 否则：thick=全部墨迹、thin=空（安全退回，绝不丢线）
 */
export function splitByStrokeWidth(mask, opts = {}) {
  const { w, h } = mask;
  let ink = 0;
  for (let i = 0; i < mask.data.length; i++) if (mask.data[i]) ink++;
  const empty = createMask(w, h);
  const histogram = {};
  if (!ink) {
    return {
      thick: empty, thin: empty, thickRaw: empty, thinRaw: empty, threshold: 0, ink: 0, thickRatio: 0, bimodal: false, histogram,
    };
  }
  const dist = distanceToBackground(mask);
  const thickness = maxFilter(dist, w, h, opts.radius ?? 1);
  const threshold = opts.threshold ?? 1.5;
  const thick = createMask(w, h);
  const thin = createMask(w, h);
  let thickCount = 0;
  for (let i = 0; i < mask.data.length; i++) {
    if (!mask.data[i]) continue;
    const hw = Math.round(thickness[i] * 2) / 2; // 以 0.5px 分桶
    histogram[hw] = (histogram[hw] || 0) + 1;
    if (thickness[i] >= threshold) {
      thick.data[i] = 1;
      thickCount++;
    } else {
      thin.data[i] = 1;
    }
  }
  const thickRatio = thickCount / ink;
  const thinCount = ink - thickCount;
  const minRatio = opts.minRatio ?? 0.03;
  const bimodal = thickCount > 0 && thinCount > 0 && thickRatio >= minRatio && thickRatio <= 1 - minRatio;
  return {
    thick: bimodal ? thick : mask,
    thin: bimodal ? thin : empty,
    thickRaw: thick,
    thinRaw: thin,
    threshold,
    ink,
    thickRatio: bimodal ? thickRatio : 1,
    bimodal,
    histogram,
  };
}

export const LINE_TYPES = {
  thick: '粗实线（可见轮廓）',
  thin: '细实线（尺寸线/剖面线/中心线）',
  dashed: '细虚线（不可见轮廓）',
  chain: '细点画线（轴线/中心线/剖切线）',
  wavy: '波浪线（断裂边界/局部剖分界）',
  double: '细双点画线（假想轮廓）',
};
