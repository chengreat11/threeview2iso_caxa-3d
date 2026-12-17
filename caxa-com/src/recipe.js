// 把 2t3 的 spec 特征/recipe 翻译成 CAXA 操作（坐标换算只在这里做一次）。
//
// 坐标约定：
//   2t3 spec：X 向右，y_top 向下（俯视图局部坐标）；模型坐标 Y_model = Y - y_top。
//   CAXA：X 向右，Y 向上，Z 向上（单位按 2t3 输出单位，通常 mm）。

export class UnsupportedFeatureError extends Error {
  constructor(message, feature) {
    super(message);
    this.name = 'UnsupportedFeatureError';
    this.feature = feature;
  }
}

export function mapPoint(x, yTop, Y) {
  return [Number(x), Number(Y - yTop)];
}

export function mapLoop(points, Y) {
  return points.map(([x, y]) => mapPoint(x, y, Y));
}

function sortedRange(r) {
  const a = Number(r[0]), b = Number(r[1]);
  return a <= b ? [a, b] : [b, a];
}

function rectLoop(x0, x1, yTop0, yTop1, Y) {
  const yA = Y - yTop1;
  const yB = Y - yTop0;
  return [[[x0, Math.min(yA, yB)], [x1, Math.min(yA, yB)], [x1, Math.max(yA, yB)], [x0, Math.max(yA, yB)]]];
}

// U 型槽（cut_slot）的二维轮廓（俯视坐标 x, y_top）
function slotLoopTop(f, X, Y) {
  const ax = f.axis || 'X';
  const side = f.side || 'min';
  const w = Number(f.width);
  const depth = Number(f.depth);
  const r = w / 2;
  const straight = Math.max(0, depth - r);
  const maxAlong = ax === 'X' ? X : Y;
  const centerAlong = f.center ?? maxAlong / 2;
  const n = 24;
  const local = [];
  // d=0 开口端，沿 d 方向伸到 depth；端部是半圆
  local.push([0, centerAlong - r]);
  local.push([straight, centerAlong - r]);
  for (let i = 1; i < n; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / n;
    local.push([straight + r * Math.cos(a), centerAlong + r * Math.sin(a)]);
  }
  local.push([straight, centerAlong + r]);
  local.push([0, centerAlong + r]);
  return local.map(([d, across]) => {
    if (ax === 'X') {
      const x = side === 'min' ? d : maxAlong - d;
      return [x, across];
    }
    const yTop = side === 'min' ? d : maxAlong - d;
    return [across, yTop];
  });
}

// 返回一个描述对象：
//   { kind:'prism', loops, z0, z1, mode:'new'|'unite'|'subtract'|'intersect' }
//   { kind:'cylinder', r, h, pt, vec, mode }
//   { kind:'block', x0,x1,y0,y1,z0,z1, mode }
//   { kind:'sphere', ... } / { kind:'spin', ... }
export function translateFeature(f, ctx) {
  const Y = Number(ctx.Y);
  const X = Number(ctx.X);
  if (!Number.isFinite(Y) || !Number.isFinite(X)) {
    throw new Error('translateFeature 需要 ctx.X 和 ctx.Y（模型包围盒 X/Y）');
  }
  const type = f.type;

  if (type === 'boss' || type === 'bore') {
    const mode = type === 'boss' ? 'unite' : 'subtract';
    const r = Number(f.d) / 2;
    const ax = f.axis || 'Z';
    if (ax === 'Z') {
      const [x, y] = f.at || [];
      const [z0, z1] = sortedRange(f.z || [0, ctx.Z ?? 0]);
      const [mx, my] = mapPoint(Number(x), Number(y), Y);
      return { kind: 'cylinder', r, h: z1 - z0, pt: [mx, my, z0], vec: [0, 0, 1], mode, desc: f.label };
    }
    if (ax === 'X') {
      const line = f.axisLine || {};
      const [x0, x1] = sortedRange(f.x);
      const my = Y - Number(line.y);
      const mz = Number(line.z);
      return { kind: 'cylinder', r, h: x1 - x0, pt: [x0, my, mz], vec: [1, 0, 0], mode, desc: f.label };
    }
    if (ax === 'Y') {
      const line = f.axisLine || {};
      const [yTop0, yTop1] = sortedRange(f.y);
      const my0 = Y - yTop1;
      const mx = Number(line.x);
      const mz = Number(line.z);
      return { kind: 'cylinder', r, h: yTop1 - yTop0, pt: [mx, my0, mz], vec: [0, 1, 0], mode, desc: f.label };
    }
    throw new UnsupportedFeatureError(`不支持的圆柱轴向 ${ax}`, f);
  }

  if (type === 'add_box' || type === 'cut_box') {
    const mode = type === 'add_box' ? 'unite' : 'subtract';
    const [x0, x1] = sortedRange(f.x);
    const [yTop0, yTop1] = sortedRange(f.y);
    const [y0, y1] = [Y - yTop1, Y - yTop0];
    const [z0, z1] = sortedRange(f.z);
    return { kind: 'block', x0, x1, y0, y1, z0, z1, mode, desc: f.label };
  }

  if (type === 'add_prism' || type === 'cut_prism') {
    const mode = type === 'add_prism' ? 'unite' : 'subtract';
    const ax = f.axis || 'Z';
    if (ax !== 'Z') {
      throw new UnsupportedFeatureError(
        `${type} 只支持沿 Z 拉伸（当前轴=${ax}）；CAXA ICAPI 的 IZProfile 固定在 XY 平面，无法直接做 X/Y 向拉伸`,
        f,
      );
    }
    const pts = f.points || [];
    if (pts.length < 3) throw new Error(`${type} 需要至少 3 个轮廓点`);
    const range = f.range || f.z;
    if (!range) throw new Error(`${type} 需要 z 或 range`);
    const [z0, z1] = sortedRange(range);
    return { kind: 'prism', loops: [mapLoop(pts, Y)], z0, z1, mode, desc: f.label };
  }

  if (type === 'cut_slot') {
    const [z0, z1] = sortedRange(f.z || [0, ctx.Z ?? 0]);
    const loopTop = slotLoopTop(f, X, Y);
    return { kind: 'prism', loops: [mapLoop(loopTop, Y)], z0, z1, mode: 'subtract', desc: f.label };
  }

  if (type === 'add_arch') {
    throw new UnsupportedFeatureError('add_arch 是沿 Y 向拉伸的拱形板；ICAPI 的 IZProfile 固定在 XY 平面，COM 适配层暂不支持', f);
  }

  throw new UnsupportedFeatureError(`未实现的特征类型 ${type}`, f);
}

export function baseDescriptor(spec, dims, baseContours) {
  const baseTop = Number(spec.z?.baseTop ?? 0);
  if (!(baseTop > 0)) return null;
  if (spec.baseProfile === 'rect') {
    return { kind: 'prism', loops: rectLoop(0, dims.X, 0, dims.Y, dims.Y), z0: 0, z1: baseTop, mode: 'new', desc: '底板（矩形）' };
  }
  if (!baseContours || !baseContours.length) {
    throw new Error('baseProfile=silhouette 需要 baseContours（从俯视剪影提取的闭合轮廓）');
  }
  return { kind: 'prism', loops: baseContours, z0: 0, z1: baseTop, mode: 'new', desc: '底板（俯视剪影）' };
}
