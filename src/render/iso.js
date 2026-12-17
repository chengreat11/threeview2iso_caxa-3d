// 等轴测渲染：只用 +X/+Y/+Z 三个朝向的面（其余面背对视线），
// 正交投影 + z-buffer（depth = x+y+z，越大越近）。输入是 mesh.js 的合并四边形。
import { createCanvas, setPx } from '../core/raster.js';

const C30 = Math.cos(Math.PI / 6);
const SHADE = {
  '+Z': [154, 180, 210],
  '+X': [124, 148, 178],
  '+Y': [112, 136, 166],
};

function project(p) {
  return {
    x: (p[0] - p[1]) * C30,
    y: (p[0] + p[1]) * 0.5 - p[2],
    d: p[0] + p[1] + p[2],
  };
}

export function renderIso(quads, opts = {}) {
  const W = opts.width ?? 1500;
  const H = opts.height ?? 1050;
  const margin = opts.margin ?? 0.08;
  const dims = opts.dims || null;
  const mx = !!opts.mirrorX;
  const my = !!opts.mirrorY;
  // 可视面：默认 +X/+Y/+Z；镜像 X/Y 后相应看到 -X/-Y 侧的面（只换视角，几何不变）
  const vis = new Set([mx ? '-X' : '+X', my ? '-Y' : '+Y', '+Z']);
  const shadeOf = (d) => (d === '+Z' || d === '-Z' ? SHADE['+Z'] : (d === '+X' || d === '-X' ? SHADE['+X'] : SHADE['+Y']));
  const faces = [];
  for (const q of quads) {
    if (!vis.has(q.dir)) continue;
    const v = dims ? q.v.map((p) => [mx ? dims.X - p[0] : p[0], my ? dims.Y - p[1] : p[1], p[2]]) : q.v;
    faces.push({ dir: q.dir, v, shade: shadeOf(q.dir) });
  }
  // 投影包围盒
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const q of faces) {
    for (const p of q.v) {
      const s = project(p);
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return createCanvas(W, H, [255, 255, 255]);
  }
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const scale = Math.min((W * (1 - 2 * margin)) / spanX, (H * (1 - 2 * margin)) / spanY);
  const ox = (W - spanX * scale) / 2 - minX * scale;
  const oy = (H - spanY * scale) / 2 - minY * scale;
  const cv = createCanvas(W, H, opts.bg ?? [250, 250, 250]);
  const zbuf = new Float32Array(W * H).fill(-Infinity);

  for (const q of faces) {
    const proj = q.v.map((p) => {
      const s = project(p);
      return { x: s.x * scale + ox, y: s.y * scale + oy, d: s.d };
    });
    let bx0 = Infinity;
    let bx1 = -Infinity;
    let by0 = Infinity;
    let by1 = -Infinity;
    for (const p of proj) {
      if (p.x < bx0) bx0 = p.x;
      if (p.x > bx1) bx1 = p.x;
      if (p.y < by0) by0 = p.y;
      if (p.y > by1) by1 = p.y;
    }
    const y0 = Math.max(0, Math.floor(by0));
    const y1 = Math.min(H - 1, Math.ceil(by1));
    // depth 在屏幕坐标上是仿射函数，用前三个不共线角点定系数
    const p0 = proj[0];
    const p1 = proj[1];
    const p2 = proj[2];
    const det = (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
    if (Math.abs(det) < 1e-9) continue;
    const a = ((p1.d - p0.d) * (p2.y - p0.y) - (p2.d - p0.d) * (p1.y - p0.y)) / det;
    const b = ((p1.x - p0.x) * (p2.d - p0.d) - (p2.x - p0.x) * (p1.d - p0.d)) / det;
    const color = q.shade;
    const n = proj.length;
    // 扫描线填充（按像素中心四舍五入，相邻薄四边形互相搭接 1px，不会漏缝）
    for (let y = y0; y <= y1; y++) {
      const sy = y + 0.5;
      const xs = [];
      for (let e = 0; e < n; e++) {
        const A = proj[e];
        const B = proj[(e + 1) % n];
        if ((A.y <= sy && B.y > sy) || (B.y <= sy && A.y > sy)) {
          xs.push(A.x + ((sy - A.y) * (B.x - A.x)) / (B.y - A.y));
        }
      }
      if (xs.length < 2) continue;
      let xa = Math.round(Math.min(...xs));
      let xb = Math.round(Math.max(...xs));
      if (xa > xb) { const t = xa; xa = xb; xb = t; }
      xa = Math.max(0, xa);
      xb = Math.min(W - 1, xb);
      for (let x = xa; x <= xb; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const d = p0.d + a * (px - p0.x) + b * (py - p0.y);
        const idx = y * W + x;
        if (d <= zbuf[idx]) continue;
        zbuf[idx] = d;
        setPx(cv, x, y, color);
      }
    }
  }
  return cv;
}
