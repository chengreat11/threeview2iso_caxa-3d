// 从 2t3 俯视剪影（二值掩膜）提取闭合轮廓（像素边界追踪 + 共线点/DP 简化）。
// 返回的是 CAXA 模型坐标（X 向右、Y 向上）的闭合环列表，每个环是 [[x,y],...]。

function simplifyCollinear(points) {
  // 去掉连续共线点
  if (points.length <= 3) return points;
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[(i - 1 + points.length) % points.length];
    const b = points[i];
    const c = points[(i + 1) % points.length];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) > 1e-9) out.push(b);
  }
  return out;
}

function dp(points, eps) {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    let maxD = 0, idx = -1;
    const [x0, y0] = points[i0];
    const [x1, y1] = points[i1];
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    for (let i = i0 + 1; i < i1; i++) {
      const [x, y] = points[i];
      let d;
      if (len < 1e-12) d = Math.hypot(x - x0, y - y0);
      else d = Math.abs(dx * (y - y0) - dy * (x - x0)) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (idx >= 0 && maxD > eps) {
      keep[idx] = 1;
      stack.push([i0, idx], [idx, i1]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

function simplifyClosedLoop(loop, eps) {
  if (loop.length <= 4) return loop;
  // 环闭合处理：复制首点，对中间点做 DP，再去掉尾点
  const open = loop.concat([loop[0]]);
  let d = dp(open, eps);
  if (d.length > 1 && d[0][0] === d[d.length - 1][0] && d[0][1] === d[d.length - 1][1]) d.pop();
  d = simplifyCollinear(d);
  return d;
}

// 追踪二值掩膜边界：按像素方格边构造有向边，再拼接成闭环
function traceLoops(mask) {
  const { w, h, data } = mask;
  const filled = (x, y) => (x >= 0 && y >= 0 && x < w && y < h && data[y * w + x]) ? 1 : 0;
  const edges = [];
  const add = (x1, y1, x2, y2) => edges.push([x1, y1, x2, y2]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) add(x, y, x + 1, y);           // 上边 →
      if (!filled(x + 1, y)) add(x + 1, y, x + 1, y + 1);   // 右边 ↓
      if (!filled(x, y + 1)) add(x + 1, y + 1, x, y + 1);   // 下边 ←
      if (!filled(x - 1, y)) add(x, y + 1, x, y);           // 左边 ↑
    }
  }
  const byStart = new Map();
  const key = (x, y) => x + ',' + y;
  for (let i = 0; i < edges.length; i++) {
    const k = key(edges[i][0], edges[i][1]);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(i);
  }
  const used = new Uint8Array(edges.length);
  const loops = [];
  for (let i = 0; i < edges.length; i++) {
    if (used[i]) continue;
    const loop = [];
    let cur = i;
    while (cur != null && !used[cur]) {
      used[cur] = 1;
      const e = edges[cur];
      loop.push([e[0], e[1]]);
      const cand = byStart.get(key(e[2], e[3]));
      let next = null;
      if (cand) {
        for (const j of cand) { if (!used[j]) { next = j; break; } }
      }
      cur = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

export function outlineFromMask(mask, dims, options = {}) {
  const epsPx = options.epsilonPx ?? 0.35;
  const loopsPx = traceLoops(mask);
  const sx = dims.X / mask.w;
  const sy = dims.Y / mask.h;
  const loops = [];
  for (const loop of loopsPx) {
    const simplified = simplifyClosedLoop(loop, epsPx);
    if (simplified.length < 3) continue;
    // 掩膜 y 向下；模型 Y 向上：Y_model = Y - y * sy
    loops.push(simplified.map(([x, y]) => [
      Number((x * sx).toFixed(3)),
      Number((dims.Y - y * sy).toFixed(3)),
    ]));
  }
  loops.sort((a, b) => Math.abs(polyArea(b)) - Math.abs(polyArea(a)));
  return loops;
}

function polyArea(loop) {
  let s = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x1, y1] = loop[i];
    const [x2, y2] = loop[(i + 1) % loop.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

export function rectLoop(dims) {
  return [[[0, 0], [dims.X, 0], [dims.X, dims.Y], [0, dims.Y]]];
}
