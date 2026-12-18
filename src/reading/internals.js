// 读图结果的公共序列化与内部数据（WeakMap）分离。
// 重数据（灰度图、线宽掩膜、断续线原始数组）不挂在公共 analysis 对象上。
import { SCHEMA_VERSION } from '../schema.js';

const store = new WeakMap();

export function setInternals(analysis, internals) {
  store.set(analysis, internals);
}

export function getInternals(analysis) {
  return store.get(analysis) || null;
}

// 把一个视图对象序列化成纯 JSON（去掉掩膜）
export function serializeView(v) {
  if (!v) return null;
  return {
    role: v.role,
    bbox: v.bbox,
    silhouetteArea: v.silhouetteArea,
    fillRatio: v.fillRatio,
    openContour: v.openContour,
    lineWidth: v.lineWidth,
    axes: v.axes || [],
    section: v.section,
    groups: v.groups,
    circles: v.circles,
  };
}

export function serializeReading(analysis) {
  return {
    schemaVersion: SCHEMA_VERSION,
    file: analysis.file,
    sheet: analysis.sheet,
    lineWidth: analysis.lineWidth,
    layout: analysis.layout,
    scale: analysis.scale,
    sections: analysis.sections,
    views: {
      front: serializeView(analysis.views.front),
      top: serializeView(analysis.views.top),
      side: serializeView(analysis.views.side),
    },
    extras: analysis.extras.map(serializeView),
    annotations: analysis.annotations,
    brokenLines: analysis.brokenLines,
    blocks: analysis.blocks,
    diagnostics: analysis.diagnostics,
  };
}
