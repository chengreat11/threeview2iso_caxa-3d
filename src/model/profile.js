// 二维拉伸轮廓：直线段（点）+ 圆弧段的混合表示。
//
// 元素格式：
//   [u, v]                                  直线段的端点（折线）
//   { arc: [cx, cy, r, a0, a1] }            圆弧：圆心、半径、起止角（度，从 a0 到 a1）
//
// 轮廓按顺序首尾相接、隐式闭合。planner 生成的 cut_slot / add_arch 使用真实圆弧；
// 体素与 CAXA 后端用 expandProfile() 离散成点列；OCCT 后端用真实圆弧拉伸。

export function isArc(el) {
  return !!el && !Array.isArray(el) && Array.isArray(el.arc) && el.arc.length === 5;
}

const DEG = Math.PI / 180;

function arcPoint(arc, angleDeg) {
  return [arc[0] + arc[2] * Math.cos(angleDeg * DEG), arc[1] + arc[2] * Math.sin(angleDeg * DEG)];
}

// 仿射变换 [a,b,c,d,e,f]：u' = a*u + b*v + e, v' = c*u + d*v + f
// 支持平移、旋转、坐标交换与镜像（镜像时圆弧的扫掠方向自动翻转）。
export function transformProfile(profile, affine) {
  const [a, b, c, d, e, f] = affine;
  const det = a * d - b * c;
  if (Math.abs(Math.abs(det) - 1) > 1e-6) {
    // 非等距变换会改变圆弧半径；当前只用于坐标轴交换/镜像/平移/翻转
    throw new Error('transformProfile 仅支持等距仿射（旋转/镜像/平移），不支持缩放或错切');
  }
  const mapPoint = (p) => [a * Number(p[0]) + b * Number(p[1]) + e, c * Number(p[0]) + d * Number(p[1]) + f];
  return profile.map((el) => {
    if (Array.isArray(el)) return mapPoint(el);
    if (isArc(el)) {
      const [cx, cy, r, a0, a1] = el.arc.map(Number);
      const cc = mapPoint([cx, cy]);
      const p0 = mapPoint(arcPoint(el.arc, a0));
      const sweep = a1 - a0;
      const newA0 = Math.atan2(p0[1] - cc[1], p0[0] - cc[0]) / DEG;
      const signedSweep = det < 0 ? -sweep : sweep;
      const newA1 = newA0 + signedSweep;
      return { arc: [cc[0], cc[1], r, newA0, newA1] };
    }
    throw new Error(`未知轮廓元素：${JSON.stringify(el)}`);
  });
}

// 圆弧段离散成点列（体素 / CAXA 使用）。arcStepDeg 是相邻采样点的最大角步长。
export function expandProfile(profile, opts = {}) {
  const arcStepDeg = opts.arcStepDeg ?? 7.5;
  const pts = [];
  const push = (p) => {
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('轮廓点必须是有限数字');
    if (pts.length) {
      const last = pts[pts.length - 1];
      if (Math.abs(last[0] - x) < 1e-9 && Math.abs(last[1] - y) < 1e-9) return;
    }
    pts.push([x, y]);
  };
  for (const el of profile) {
    if (Array.isArray(el)) {
      push(el);
    } else if (isArc(el)) {
      const arc = el.arc.map(Number);
      const [, , r, a0, a1] = arc;
      if (!(r > 0)) throw new Error(`圆弧半径必须为正（收到 ${r}）`);
      const sweep = a1 - a0;
      if (Math.abs(sweep) < 1e-9) continue;
      const n = Math.max(2, Math.ceil(Math.abs(sweep) / arcStepDeg));
      push(arcPoint(arc, a0));
      for (let i = 1; i <= n; i++) push(arcPoint(arc, a0 + (sweep * i) / n));
    } else {
      throw new Error(`未知轮廓元素：${JSON.stringify(el)}`);
    }
  }
  if (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) pts.pop();
  }
  return pts;
}

export function profileSignedArea(profile, opts = {}) {
  const pts = expandProfile(profile, opts);
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

// 反转轮廓方向（点顺序反转，圆弧起止角互换）
export function reverseProfile(profile) {
  return profile.slice().reverse().map((el) => {
    if (Array.isArray(el)) return el;
    if (isArc(el)) {
      const [cx, cy, r, a0, a1] = el.arc.map(Number);
      return { arc: [cx, cy, r, a1, a0] };
    }
    throw new Error(`未知轮廓元素：${JSON.stringify(el)}`);
  });
}

// 统一成逆时针（正面积），供 OCCT 拉伸使用。
export function ensureCCWProfile(profile, opts = {}) {
  return profileSignedArea(profile, opts) < 0 ? reverseProfile(profile) : profile;
}
