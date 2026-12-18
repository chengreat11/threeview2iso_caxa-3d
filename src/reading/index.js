// 读图总入口（薄编排器）：
//   prepareDrawing  加载图纸 + 线宽分离 + 断续线检测
//   findViews       填充/腐蚀切分视图块
//   resolveLayout   视图角色与布局（manual / triple / pair / topOnly / none）
//   buildViewsFromLayout  逐视图生成墨迹/剪影
//   recognizeViews  剖视、圆、轴线/对称线、断续线归类、结构线保护、标注统计
//   resolveScale    比例标定
// 各阶段的结果是纯数据；灰度图/掩膜等重数据存进 internals（WeakMap），不挂在公共对象上。
import { prepareDrawing } from './prepare.js';
import { findViews, buildViewsFromLayout } from './views.js';
import { resolveLayout } from './layout.js';
import { recognizeViews } from './recognize.js';
import { resolveScale } from './scale.js';
import { renderReadingPng } from './draw.js';
import { setInternals, getInternals, serializeReading, serializeView } from './internals.js';

export { serializeReading, serializeView };

export function readDrawing(file, opts = {}) {
  // 阶段 1：加载 + 预处理
  const { sheet, lineWidth, broken } = prepareDrawing(file, opts);
  // 阶段 2：切块 + 布局
  const { blocks } = findViews(sheet, opts);
  const layout = resolveLayout(sheet, blocks, opts);
  // 阶段 3：视图对象
  const { views, extras } = buildViewsFromLayout(sheet, layout);
  // 阶段 4：逐视图识别
  const rec = recognizeViews({ views, extras, sheet, lineWidth, broken, opts });
  const { sections, annotations, scale } = {
    sections: rec.sections,
    annotations: rec.annotations,
    scale: resolveScale(views, opts),
  };

  // 阶段 5：诊断汇总
  const warnings = [...rec.warnings];
  warnings.push(...(layout.notes || []));
  if (!layout.threeViewReady) warnings.push('三视图不完整：三向求交（自动重建）不可用；可用 --spec 半自动堆叠');
  if (layout.top && extras.length) {
    const maybeSec = extras.find((e) => e.section && e.section.type !== 'none');
    if (!maybeSec) warnings.push('extras 中有未归属块，可能是剖视图/局部视图；请对照 reading.png 人工确认');
  }
  if (!scale.scaleKnown) warnings.push('比例未标定：输出以像素为单位（可用 --scale 或 --len 标定）');

  // 内部数据与公共对象分离：从公共视图对象上摘掉墨迹掩膜（剪影几何保留给建模用）
  const masks = new Map();
  for (const v of [...Object.values(views), ...extras].filter(Boolean)) {
    masks.set(v, { ink: v.ink, thick: v.thick, thin: v.thin });
    delete v.ink;
    delete v.thick;
    delete v.thin;
  }

  const analysis = {
    file,
    sheet: {
      w: sheet.w, h: sheet.h, threshold: sheet.threshold, inkRatio: Number(sheet.inkRatio.toFixed(4)),
      frameStripped: sheet.frameStripped, frame: sheet.frame, notes: sheet.notes,
    },
    lineWidth: {
      bimodal: lineWidth.bimodal,
      threshold: lineWidth.threshold,
      thickRatio: Number(lineWidth.thickRatio.toFixed(3)),
      inkPixels: lineWidth.ink,
      note: '粗实线=可见轮廓；细线=尺寸/剖面线/中心线；单峰时安全退回全墨迹',
    },
    layout: {
      kind: layout.kind,
      threeViewReady: !!layout.threeViewReady,
      topBelow: !layout.topAbove,
      sideRight: !!layout.sideRight,
      score: layout.score != null ? Number(layout.score.toFixed(3)) : null,
      err: layout.err != null ? Number(layout.err.toFixed(3)) : null,
      relation: layout.relation || {},
      topFlipV: !!layout.topFlipV,
      sideFlipH: !!layout.sideFlipH,
      notes: layout.notes || [],
    },
    views,
    extras,
    sections,
    scale,
    annotations,
    brokenLines: rec.brokenSummary,
    diagnostics: { warnings },
    blocks: blocks.map((b) => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, w: b.w, h: b.h, area: b.area })),
  };
  setInternals(analysis, { sheet, lineWidth, broken, gray: sheet.gray, masks });
  return analysis;
}

export function renderReadingImage(analysis) {
  const internals = getInternals(analysis);
  const gray = internals?.gray || internals?.sheet?.gray;
  return renderReadingPng(analysis, analysis.sheet.w, analysis.sheet.h, gray);
}
