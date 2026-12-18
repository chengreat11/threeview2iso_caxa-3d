// spec（半自动堆叠配方）：只认俯视轮廓 + 人工给定的 Z 向高度/特征。
//
// 坐标约定（全工程唯一一套）：
//   · 输出模型：原点在包围盒最小角，X 向右，Y 向后（俯视图"向上"），Z 向上；
//   · spec 里的所有二维坐标 x/y 都用"俯视图局部坐标"：x 自左向右、y 自上向下，单位与输出一致（mm 或 px）。
//   内部只在体素化时换算一次：y_model = Y - y_top。
//
// 支持的特征：
//   boss / bore            {at:[x,y], d, z:[z0,z1]}          Z 向圆柱 加/减
//   boss / bore (水平)     {axis:'X'|'Y', axisLine:{y,z}|{x,z}, d, x:[a,b]|y:[a,b]}
//   add_box / cut_box      {x:[x0,x1], y:[y0,y1], z:[z0,z1]}
//   add_prism / cut_prism  {axis:'Z'|'X'|'Y', points, z|x|y:[a,b]}   多边形沿轴拉伸
//   cut_slot               {axis:'X'|'Y', side:'min'|'max', width, depth, center, z:[z0,z1]}
//   add_arch               {x,y,zBottom,zSpring,r}  带半圆顶的立板（可选）

import { resolveSpecParameters } from './params.js';

export const FEATURE_TYPES = [
  'boss', 'bore', 'add_box', 'cut_box', 'add_prism', 'cut_prism', 'cut_slot', 'add_arch',
];

export function normalizeSpec(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('spec 必须是 JSON 对象');
  // 参数化：先解析 params，再把数值字段里的表达式替换成数字（label/note 等字符串原样保留）
  const resolved = resolveSpecParameters(raw);
  const src = resolved.spec;
  const z = src.z || {};
  const total = Number(z.total ?? 0);
  if (!(total > 0)) throw new Error('spec.z.total 必须为正数（零件总高）');
  const baseTop = Number(z.baseTop ?? 0);
  const features = Array.isArray(src.features) ? src.features : [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (!f || typeof f !== 'object') throw new Error(`features[${i}] 不是对象`);
    if (!FEATURE_TYPES.includes(f.type)) {
      throw new Error(`features[${i}] 未知类型 "${f.type}"（支持：${FEATURE_TYPES.join('/')}）`);
    }
  }
  const out = {
    name: src.name || opts.name || '零件',
    units: src.units || opts.units || 'mm',
    note: src.note || '',
    baseProfile: src.baseProfile === 'rect' ? 'rect' : 'silhouette',
    z: { baseTop, total },
    features,
  };
  if (resolved.params && Object.keys(resolved.params).length) out.params = resolved.params;
  return out;
}

export function loadSpecFile(fs, path) {
  return normalizeSpec(JSON.parse(fs.readFileSync(path, 'utf8')));
}
