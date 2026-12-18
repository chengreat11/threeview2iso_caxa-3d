// spec（俯视局部坐标，y 向下）→ 规范化三维特征 IR（模型坐标，Y 向后）的唯一换算点。
//
// 约定：
//   模型坐标：X 向右、Y 向后、Z 向上，原点在包围盒最小角；
//   spec 二维坐标：x 向右、y 自上向下；换算 Y_model = dims.Y - y_top，全工程只在这里做一次。
//
// 输入：normalizeSpec() 之后的 spec + dims {X,Y,Z} + 可选 silhouette 掩膜（用于生成 base.contours）。
// 输出：{ ir, warnings }，ir 可被体素、CAXA 等任意后端消费。

import { IR_VERSION } from '../schema.js';
import { outlineFromMask, rectLoop } from './outline.js';
import { transformProfile, expandProfile } from './profile.js';

function num(v, what) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${what} 必须是数字（收到 ${JSON.stringify(v)}）`);
  return n;
}

function range2(pair, what) {
  if (!Array.isArray(pair) || pair.length < 2) throw new Error(`${what} 需要 [a,b] 区间`);
  const a = num(pair[0], what);
  const b = num(pair[1], what);
  return a <= b ? [a, b] : [b, a];
}

// U 型槽（cut_slot）的轮廓：先在局部坐标 (d, across) 生成（含真实圆弧），再映射到俯视坐标。
function slotProfileLocal(f, X, Y) {
  const ax = f.axis || 'X';
  const side = f.side || 'min';
  const w = num(f.width, 'cut_slot.width');
  const depth = num(f.depth, 'cut_slot.depth');
  const r = w / 2;
  const straight = Math.max(0, depth - r);
  const maxAlong = ax === 'X' ? X : Y;
  const centerAlong = f.center ?? maxAlong / 2;
  const local = [];
  local.push([0, centerAlong - r]);
  if (straight > 1e-9) local.push([straight, centerAlong - r]);
  // 端头半圆：从下端点 (-90°) 逆时针到上端点 (+90°)
  local.push({ arc: [straight, centerAlong, r, -90, 90] });
  local.push([0, centerAlong + r]);
  return local;
}

function slotProfileTop(f, X, Y) {
  const ax = f.axis || 'X';
  const side = f.side || 'min';
  const maxAlong = ax === 'X' ? X : Y;
  const local = slotProfileLocal(f, X, Y);
  const affine = ax === 'X'
    ? (side === 'min' ? [1, 0, 0, 1, 0, 0] : [-1, 0, 0, 1, maxAlong, 0])
    : (side === 'min' ? [0, 1, 1, 0, 0, 0] : [0, 1, -1, 0, 0, maxAlong]);
  return transformProfile(local, affine);
}

// 兼容旧导出：离散成点列的槽轮廓（x, y_top）
export function slotLoopTop(f, X, Y) {
  return expandProfile(slotProfileTop(f, X, Y));
}

// 拱形立板（add_arch）：XZ 平面轮廓（含真实圆弧），沿 Y 拉伸
function archProfileXZ(f, spec) {
  const [x0, x1] = range2(f.x, 'add_arch.x');
  const r = num(f.r ?? (x1 - x0) / 2, 'add_arch.r');
  const zB = num(f.zBottom ?? spec.z.baseTop, 'add_arch.zBottom');
  const zS = num(f.zSpring ?? (num(f.zTop, 'add_arch.zTop') - r), 'add_arch.zSpring');
  const cx = (x0 + x1) / 2;
  const half = (x1 - x0) / 2;
  const rr = Math.min(r, half);
  const pts = [[x0, zB], [x1, zB], [x1, zS]];
  if (rr > 1e-9) pts.push({ arc: [cx, zS, rr, 0, 180] });
  // arc 终点是 (cx-rr, zS)，再回到左边竖边
  pts.push([x0, zS]);
  return pts;
}

// 兼容旧导出：离散成点列的拱形轮廓
export function archLoopXZ(f, spec) {
  return expandProfile(archProfileXZ(f, spec));
}

// 单个 spec 特征 → IR 特征（不含 id；坐标全部换算到模型坐标）。
export function specFeatureToIR(f, ctx) {
  const { dims } = ctx;
  const X = num(dims.X, 'dims.X');
  const Y = num(dims.Y, 'dims.Y');
  const Z = num(dims.Z, 'dims.Z');
  const yM = (yTop) => Y - num(yTop, 'y');
  const t = f.type;
  const isAdd = t === 'boss' || t === 'add_box' || t === 'add_prism' || t === 'add_arch';
  const base = { op: isAdd ? 'add' : 'cut', label: f.label || '', sourceType: t };

  if (t === 'boss' || t === 'bore') {
    const r = num(f.d, `${t}.d`) / 2;
    if (r <= 0) throw new Error(`${t}.d 必须为正`);
    const ax = f.axis || 'Z';
    if (ax === 'Z') {
      const [x, y] = f.at || [];
      const [z0, z1] = range2(f.z || [0, Z], `${t}.z`);
      return { ...base, shape: { type: 'cylinder', p0: [num(x, `${t}.at[0]`), yM(y), z0], p1: [num(x, `${t}.at[0]`), yM(y), z1], r } };
    }
    const line = f.axisLine || {};
    if (ax === 'X') {
      const [x0, x1] = range2(f.x, `${t}.x`);
      const y = yM(line.y);
      const z = num(line.z, `${t}.axisLine.z`);
      return { ...base, shape: { type: 'cylinder', p0: [x0, y, z], p1: [x1, y, z], r } };
    }
    if (ax === 'Y') {
      const [yT0, yT1] = range2(f.y, `${t}.y`);
      const x = num(line.x, `${t}.axisLine.x`);
      const z = num(line.z, `${t}.axisLine.z`);
      return { ...base, shape: { type: 'cylinder', p0: [x, Y - yT1, z], p1: [x, Y - yT0, z], r } };
    }
    throw new Error(`${t} 不支持的轴向 ${ax}`);
  }

  if (t === 'add_box' || t === 'cut_box') {
    const [x0, x1] = range2(f.x, `${t}.x`);
    const [yT0, yT1] = range2(f.y, `${t}.y`);
    const [z0, z1] = range2(f.z, `${t}.z`);
    return { ...base, shape: { type: 'box', min: [x0, Y - yT1, z0], max: [x1, Y - yT0, z1] } };
  }

  if (t === 'add_prism' || t === 'cut_prism') {
    const ax = f.axis || 'Z';
    const pts = Array.isArray(f.points) ? f.points : [];
    if (pts.length < 3) throw new Error(`${t} 需要至少 3 个 points`);
    if (ax === 'Z') {
      const [z0, z1] = range2(f.range || f.z, `${t}.z/range`);
      return { ...base, shape: { type: 'prism', axis: 'Z', profile: pts.map(([x, y]) => [num(x, 'x'), yM(y)]), range: [z0, z1] } };
    }
    if (ax === 'X') {
      const [x0, x1] = range2(f.x || f.range, `${t}.x/range`);
      return { ...base, shape: { type: 'prism', axis: 'X', profile: pts.map(([y, z]) => [yM(y), num(z, 'z')]), range: [x0, x1] } };
    }
    if (ax === 'Y') {
      const [yT0, yT1] = range2(f.y || f.range, `${t}.y/range`);
      return { ...base, shape: { type: 'prism', axis: 'Y', profile: pts.map(([x, z]) => [num(x, 'x'), num(z, 'z')]), range: [Y - yT1, Y - yT0] } };
    }
    throw new Error(`${t} 不支持的轴向 ${ax}`);
  }

  if (t === 'cut_slot') {
    const [z0, z1] = range2(f.z || [0, ctx.baseTop ?? 0], 'cut_slot.z');
    const top = slotProfileTop(f, X, Y);
    // 俯视 y → 模型 Y（镜像变换，圆弧扫掠方向自动翻转）
    const profile = transformProfile(top, [1, 0, 0, -1, 0, Y]);
    return { ...base, shape: { type: 'prism', axis: 'Z', profile, range: [z0, z1] } };
  }

  if (t === 'add_arch') {
    const [yT0, yT1] = range2(f.y, 'add_arch.y');
    return { ...base, shape: { type: 'prism', axis: 'Y', profile: archProfileXZ(f, ctx.spec), range: [Y - yT1, Y - yT0] } };
  }

  throw new Error(`未实现的特征类型 ${t}`);
}

// 整份 spec → IR。
// opts: { dims:{X,Y,Z}, silhouette?:mask, baseContours?:loops, outlineEpsilonPx?:number }
export function planFromSpec(spec, opts = {}) {
  const dims = {
    X: num(opts.dims?.X, 'dims.X'),
    Y: num(opts.dims?.Y, 'dims.Y'),
    Z: num(opts.dims?.Z ?? spec.z?.total, 'dims.Z'),
  };
  if (!(dims.X > 0) || !(dims.Y > 0) || !(dims.Z > 0)) throw new Error('dims X/Y/Z 必须为正');
  const warnings = [];
  const baseTop = Number(spec.z?.baseTop ?? 0);
  let base = null;
  if (baseTop > 0) {
    base = {
      profile: spec.baseProfile === 'rect' ? 'rect' : 'silhouette',
      height: baseTop,
    };
    if (base.profile === 'silhouette') {
      if (opts.baseContours && opts.baseContours.length) {
        base.contours = opts.baseContours;
      } else if (opts.silhouette) {
        base.contours = outlineFromMask(opts.silhouette, dims, { epsilonPx: opts.outlineEpsilonPx ?? 0.75 });
      } else {
        warnings.push('baseProfile=silhouette 但没有提供剪影或轮廓：IR 不含 base.contours，后端需要外部轮廓');
      }
    } else {
      base.contours = rectLoop(dims);
    }
  }
  const ctx = { dims, spec, baseTop };
  const features = spec.features.map((f, i) => {
    const irF = specFeatureToIR(f, ctx);
    return { id: `f${i + 1}`, ...irF };
  });
  return {
    ir: {
      irVersion: IR_VERSION,
      name: spec.name,
      units: spec.units,
      dims,
      base,
      features,
    },
    warnings,
  };
}

export { slotProfileTop, archProfileXZ };
