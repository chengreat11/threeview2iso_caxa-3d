// 规范化三维特征 IR（canonical feature IR）。
//
// 所有坐标均为模型坐标：X 向右、Y 向后（俯视图向上）、Z 向上，原点在包围盒最小角。
// 形状（shape）：
//   { type:'box', min:[x,y,z], max:[x,y,z] }
//   { type:'cylinder', p0:[x,y,z], p1:[x,y,z], r }            p0→p1 为轴线（轴对齐）
//   { type:'prism', axis:'X'|'Y'|'Z', profile:[[u,v],...], range:[a0,a1] }
//       axis='Z': profile 为 [x,y]，range 为 z
//       axis='X': profile 为 [y,z]，range 为 x
//       axis='Y': profile 为 [x,z]，range 为 y
// 操作（op）：'add' 加料 / 'cut' 减料。base 单独描述（见 planner.js）。

import { IR_VERSION } from '../schema.js';
import { isArc } from './profile.js';

export function shapeSummary(shape) {
  if (!shape) return '未知形状';
  switch (shape.type) {
    case 'box':
      return `box ${shape.min.map((v) => +Number(v).toFixed(3))} → ${shape.max.map((v) => +Number(v).toFixed(3))}`;
    case 'cylinder':
      return `cylinder r=${+Number(shape.r).toFixed(3)} ${shape.p0.map((v) => +Number(v).toFixed(3))} → ${shape.p1.map((v) => +Number(v).toFixed(3))}`;
    case 'prism':
      {
        const arcs = shape.profile.filter(isArc).length;
        const tail = arcs ? `（含 ${arcs} 段圆弧）` : '';
        return `prism 沿 ${shape.axis}，${shape.profile.length} 元素${tail}，范围 ${shape.range.map((v) => +Number(v).toFixed(3))}`;
      }
    default:
      return String(shape.type);
  }
}

export function featureSummary(feature) {
  const verb = feature.op === 'add' ? '加' : '减';
  return `${verb}${shapeSummary(feature.shape)}`;
}

// 校验 IR 的基本结构（不依赖具体后端）。
export function validateIR(ir) {
  if (!ir || typeof ir !== 'object') throw new Error('IR 必须是对象');
  if (ir.irVersion !== IR_VERSION) throw new Error(`不支持的 IR 版本：${ir.irVersion}（期望 ${IR_VERSION}）`);
  if (!Array.isArray(ir.features)) throw new Error('IR.features 必须是数组');
  for (const f of ir.features) {
    if (!['add', 'cut'].includes(f.op)) throw new Error(`特征 ${f.id} 的 op 非法：${f.op}`);
    const s = f.shape;
    if (!s || !s.type) throw new Error(`特征 ${f.id} 缺少 shape`);
    if (s.type === 'box') {
      for (const k of ['min', 'max']) {
        if (!Array.isArray(s[k]) || s[k].length !== 3 || s[k].some((v) => !Number.isFinite(v))) {
          throw new Error(`特征 ${f.id} 的 box.${k} 非法`);
        }
      }
    } else if (s.type === 'cylinder') {
      if (!Number.isFinite(s.r) || !(s.r > 0)) throw new Error(`特征 ${f.id} 的圆柱半径非法`);
      for (const k of ['p0', 'p1']) {
        if (!Array.isArray(s[k]) || s[k].length !== 3 || s[k].some((v) => !Number.isFinite(v))) {
          throw new Error(`特征 ${f.id} 的 cylinder.${k} 非法`);
        }
      }
    } else if (s.type === 'prism') {
      if (!['X', 'Y', 'Z'].includes(s.axis)) throw new Error(`特征 ${f.id} 的 prism.axis 非法：${s.axis}`);
      if (!Array.isArray(s.profile) || s.profile.length < 3) throw new Error(`特征 ${f.id} 的 prism.profile 至少需要 3 个元素`);
      for (const el of s.profile) {
        if (Array.isArray(el)) {
          if (el.length < 2 || !Number.isFinite(Number(el[0])) || !Number.isFinite(Number(el[1]))) {
            throw new Error(`特征 ${f.id} 的 prism.profile 含非法点`);
          }
        } else if (isArc(el)) {
          const [cx, cy, r, a0, a1] = el.arc;
          if (![cx, cy, r, a0, a1].every((v) => Number.isFinite(Number(v))) || !(Number(r) > 0)) {
            throw new Error(`特征 ${f.id} 的 prism.profile 含非法圆弧`);
          }
        } else {
          throw new Error(`特征 ${f.id} 的 prism.profile 含未知元素`);
        }
      }
      if (!Array.isArray(s.range) || s.range.length !== 2 || s.range.some((v) => !Number.isFinite(v))) {
        throw new Error(`特征 ${f.id} 的 prism.range 非法`);
      }
    } else {
      throw new Error(`特征 ${f.id} 的形状类型未定义：${s.type}`);
    }
  }
  return ir;
}

// 后端能力预检：在启动任何重型后端（如 CAXA）之前，一次性列出所有不支持的特征。
// capabilities: { name, check(shape, feature) -> { ok, reason?, alternatives? } }
export function preflightIR(ir, capabilities) {
  validateIR(ir);
  const unsupported = [];
  for (const f of ir.features) {
    const verdict = capabilities?.check ? capabilities.check(f.shape, f) : null;
    if (verdict && verdict.ok === false) {
      unsupported.push({
        id: f.id,
        type: f.sourceType || f.shape.type,
        shape: f.shape.type,
        label: f.label || '',
        summary: featureSummary(f),
        reason: verdict.reason || '该后端不支持此形状',
        alternatives: verdict.alternatives || [],
      });
    }
  }
  return {
    backend: capabilities?.name || 'unknown',
    ok: unsupported.length === 0,
    featureCount: ir.features.length,
    unsupported,
  };
}

export { IR_VERSION };
