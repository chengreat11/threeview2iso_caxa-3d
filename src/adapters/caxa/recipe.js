// IR 特征 → CAXA 操作描述符。坐标换算已在 planner 完成（模型坐标），这里不再做坐标变换。
//
// 描述符：
//   { kind:'prism', loops, z0, z1, mode:'new'|'unite'|'subtract', desc }
//   { kind:'cylinder', r, h, pt, vec, mode, desc }
//   { kind:'block', x0,x1,y0,y1,z0,z1, mode, desc }

import { specFeatureToIR } from '../../model/planner.js';
import { rectLoop } from '../../model/outline.js';
import { expandProfile } from '../../model/profile.js';

export class UnsupportedFeatureError extends Error {
  constructor(message, feature) {
    super(message);
    this.name = 'UnsupportedFeatureError';
    this.feature = feature;
  }
}

export class UnsupportedFeaturesError extends Error {
  constructor(items) {
    const list = (items || []).map((i) => `${i.id}：${i.summary || i.label || i.type}（${i.reason}${i.alternatives?.length ? '；可选：' + i.alternatives.join(' / ') : ''}）`);
    super(`CAXA 后端不支持 ${items?.length || 0} 个特征：\n  - ${list.join('\n  - ')}`);
    this.name = 'UnsupportedFeaturesError';
    this.items = items || [];
  }
}

// 兼容旧接口：spec 二维坐标 → 模型坐标（Y_model = Y - y_top）
export function mapPoint(x, yTop, Y) {
  return [Number(x), Number(Y - yTop)];
}

export function mapLoop(points, Y) {
  return points.map(([x, y]) => mapPoint(x, y, Y));
}

function sortedRange(r) {
  const a = Number(r[0]);
  const b = Number(r[1]);
  return a <= b ? [a, b] : [b, a];
}

function modeOf(op) {
  if (op === 'add') return 'unite';
  if (op === 'cut') return 'subtract';
  if (op === 'intersect') return 'intersect';
  throw new Error(`未知操作 op=${op}`);
}

// IR 特征 → CAXA 描述符（不做坐标换算）
export function translateIRFeature(feature) {
  const s = feature.shape;
  const mode = modeOf(feature.op);
  const desc = feature.label || '';
  if (!s || !s.type) throw new Error(`特征 ${feature.id || ''} 缺少 shape`);

  if (s.type === 'box') {
    const [x0, x1] = sortedRange([s.min[0], s.max[0]]);
    const [y0, y1] = sortedRange([s.min[1], s.max[1]]);
    const [z0, z1] = sortedRange([s.min[2], s.max[2]]);
    return { kind: 'block', x0, x1, y0, y1, z0, z1, mode, desc };
  }

  if (s.type === 'cylinder') {
    const [p0, p1] = [s.p0, s.p1];
    const same = (a, b) => Math.abs(a - b) < 1e-9;
    let axis = null;
    if (same(p0[0], p1[0]) && same(p0[1], p1[1])) axis = 'Z';
    else if (same(p0[1], p1[1]) && same(p0[2], p1[2])) axis = 'X';
    else if (same(p0[0], p1[0]) && same(p0[2], p1[2])) axis = 'Y';
    if (!axis) throw new UnsupportedFeatureError('圆柱轴线不是 X/Y/Z 轴对齐', feature);
    const a0 = p0[axis === 'X' ? 0 : axis === 'Y' ? 1 : 2];
    const a1 = p1[axis === 'X' ? 0 : axis === 'Y' ? 1 : 2];
    const lo = a0 <= a1 ? p0 : p1;
    const vec = axis === 'X' ? [1, 0, 0] : axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
    return { kind: 'cylinder', r: Number(s.r), h: Math.abs(Number(a1) - Number(a0)), pt: lo.map(Number), vec, mode, desc };
  }

  if (s.type === 'prism') {
    if (s.axis !== 'Z') {
      throw new UnsupportedFeatureError(
        `沿 ${s.axis} 拉伸的多边形不支持（当前仅支持 Z 向）：CAXA ICAPI 的 IZProfile 固定在 XY 平面，无法直接做 X/Y 向拉伸`,
        feature,
      );
    }
    const [z0, z1] = sortedRange(s.range);
    // 多环（俯视剪影）vs 单环轮廓；圆弧一律离散成点列（CAXA 的 CreateArc 会卡死）
    const multiLoop = Array.isArray(s.profile[0]) && Array.isArray(s.profile[0][0]);
    const loops = multiLoop
      ? s.profile.map((loop) => expandProfile(loop))
      : [expandProfile(s.profile)];
    return { kind: 'prism', loops, z0, z1, mode, desc };
  }

  throw new UnsupportedFeatureError(`未实现的形状类型 ${s.type}`, feature);
}

// 兼容旧接口：spec 特征 + ctx {X,Y,Z,spec?,baseTop?} → CAXA 描述符
export function translateFeature(f, ctx) {
  const Y = Number(ctx.Y);
  const X = Number(ctx.X);
  if (!Number.isFinite(Y) || !Number.isFinite(X)) {
    throw new Error('translateFeature 需要 ctx.X 和 ctx.Y（模型包围盒 X/Y）');
  }
  const dims = { X, Y, Z: Number(ctx.Z ?? ctx.ZDim ?? 0) };
  const irF = specFeatureToIR(f, { dims, spec: ctx.spec, baseTop: ctx.baseTop ?? ctx.spec?.z?.baseTop ?? 0 });
  return translateIRFeature({ id: f.id, ...irF });
}

// base 描述符。同时兼容：
//   新：IR base { profile:'rect'|'silhouette', height, contours }
//   旧：spec { baseProfile, z:{baseTop} } + baseContours
export function baseDescriptor(baseOrSpec, dims, baseContours) {
  let base;
  if (baseOrSpec && baseOrSpec.profile) {
    base = baseOrSpec;
  } else {
    base = {
      profile: baseOrSpec?.baseProfile === 'rect' ? 'rect' : 'silhouette',
      height: Number(baseOrSpec?.z?.baseTop ?? 0),
      contours: baseContours,
    };
  }
  if (!(base.height > 0)) return null;
  if (base.profile === 'rect') {
    const loops = base.contours && base.contours.length ? base.contours : rectLoop(dims);
    return { kind: 'prism', loops, z0: 0, z1: Number(base.height), mode: 'new', desc: '底板（矩形）' };
  }
  if (!base.contours || !base.contours.length) {
    throw new Error('baseProfile=silhouette 需要 baseContours / base.contours（从俯视剪影提取的闭合轮廓）');
  }
  return { kind: 'prism', loops: base.contours, z0: 0, z1: Number(base.height), mode: 'new', desc: '底板（俯视剪影）' };
}
