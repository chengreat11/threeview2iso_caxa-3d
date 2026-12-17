// 读图总入口：图纸文件 → DrawingAnalysis（视图/剪影/剖视/圆/标注/比例/诊断）。
//
// 数据流：
//   loadSheet（图像→墨迹）
//     → splitByStrokeWidth（国标粗细线）
//     → findViews / buildView（填充+腐蚀切分视图，逐视图剪影）
//     → classifyLayout（第一角/第三角排布配对，未归属块留给剖视）
//     → 每视图 classifySection + detectCircles
//     → 诊断 & 缩放 & 诊断图
import { loadSheet } from '../io/loader.js';
import { detectBrokenLines } from './brokenLines.js';
import { splitByStrokeWidth } from './lines.js';
import { findViews, buildView } from './views.js';
import { classifyLayout } from './classify.js';
import { analyzeSections } from './section.js';
import { detectCircles } from './circles.js';
import { analyzeAnnotations } from './annotations.js';
import { resolveScale } from './scale.js';
import { renderReadingPng } from './draw.js';

function boxToBbox(b, sheet) {
  const [x0, y0, x1, y1] = b.map((v) => Math.round(v));
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function readDrawing(file, opts = {}) {
  const sheet = loadSheet(file, opts);
  const lw = splitByStrokeWidth(sheet.ink, {});
  // 虚线/点画线（断续直线）：从实体墨迹里剔除，只保留连续轮廓再切视图/填剪影/找圆
  const broken = detectBrokenLines(lw.thinRaw, {});
  const { blocks, usable } = findViews(sheet, opts);
  const warnings = [];

  // 视图角色与框
  let layout;
  const boxes = opts.boxes || {};
  if (boxes.front && boxes.top && boxes.side) {
    const fb = boxToBbox(boxes.front, sheet);
    const tb = boxToBbox(boxes.top, sheet);
    const sb = boxToBbox(boxes.side, sheet);
    const topBelow = tb.y0 > fb.y1 - 2;
    const sideRight = sb.x0 > fb.x1 - 2;
    layout = {
      kind: 'manual',
      front: { bbox: fb, area: fb.w * fb.h, openContour: false },
      top: { bbox: tb, area: tb.w * tb.h, openContour: false },
      side: { bbox: sb, area: sb.w * sb.h, openContour: false },
      extrasSeed: [],
      topAbove: !topBelow,
      sideRight,
      score: 1,
      err: 0,
      relation: {},
      notes: ['视图框由 --box 手动指定'],
      threeViewReady: true,
      topFlipV: !!(opts.thirdAngle ? !topBelow : topBelow),
      sideFlipH: !!(opts.thirdAngle ? !sideRight : sideRight),
    };
  } else {
    layout = classifyLayout(blocks, sheet.w, sheet.h, { ...opts, ink: sheet.ink });
    if (boxes.top) {
      const tb = boxToBbox(boxes.top, sheet);
      layout.top = { bbox: tb, area: tb.w * tb.h, openContour: false };
      layout.notes.push('俯视图框由 --box top= 指定');
    }
    if (boxes.front) {
      const fb = boxToBbox(boxes.front, sheet);
      layout.front = { bbox: fb, area: fb.w * fb.h, openContour: false };
    }
    if (boxes.side) {
      const sb = boxToBbox(boxes.side, sheet);
      layout.side = { bbox: sb, area: sb.w * sb.h, openContour: false };
    }
  }

  const mk = (g, role) => buildView(sheet, g.bbox || g, role, {
    openContour: g.openContour, fillRatio: g.fillRatio,
  });
  const views = { front: null, top: null, side: null };
  for (const role of ['front', 'top', 'side']) {
    if (!layout[role]) continue;
    views[role] = mk(layout[role], role);
  }
  const extras = (layout.extras || []).map((g) => mk(g, 'extra'));

  // 每视图：剖视 + 圆
  const allViews = [...Object.values(views), ...extras].filter(Boolean);
  for (const v of allViews) {
    v.section = null; // 在 serializable 里由 analyzeSections 填
    v.circles = [];
    v.groups = [];
  }
  const sections = analyzeSections({ front: views.front, top: views.top, side: views.side });
  for (const [role, sec] of Object.entries(sections.perView)) views[role].section = sec;
  for (const e of extras) {
    const r = analyzeSections({ extra: e });
    e.section = r.perView.extra;
  }
  for (const v of allViews) {
    const cr = detectCircles(v, opts.circleOpts || {});
    v.circles = cr.circles;
    v.groups = cr.groups;
  }

  // ---- 对称线 / 孔·轴中心线的重点监测 ----
  // ① 轴线：过每个圆心（孔/轴）的 H/V 线 + 视图包围盒的对称中心线
  for (const v of allViews) {
    const axes = [];
    for (const g of v.groups) {
      axes.push({ kind: 'centerline', orientation: 'H', pos: Number(g.cy.toFixed(1)), through: [g.cx, Number(g.cy.toFixed(1))] });
      axes.push({ kind: 'centerline', orientation: 'V', pos: Number(g.cx.toFixed(1)), through: [Number(g.cx.toFixed(1)), g.cy] });
    }
    axes.push({ kind: 'symmetry', orientation: 'H', pos: Number((v.bbox.h / 2).toFixed(1)) });
    axes.push({ kind: 'symmetry', orientation: 'V', pos: Number((v.bbox.w / 2).toFixed(1)) });
    v.axes = axes;
  }
  // ② 断续直线归类：贴着轴线的=中心线/对称线（只作定位，不当结构）；其余=虚线等
  const AXIS_TOL = 3;
  const axisHits = [];
  for (const c of broken.chains) {
    let hitAxes = [];
    for (const v of allViews) {
      const b = v.bbox;
      const lx = c.x0 - b.x0;
      const ly = c.y0 - b.y0;
      const lx1 = c.x1 - b.x0;
      const ly1 = c.y1 - b.y0;
      const inView = Math.max(lx, lx1) >= -4 && Math.min(lx, lx1) <= b.w + 4 && Math.max(ly, ly1) >= -4 && Math.min(ly, ly1) <= b.h + 4;
      if (!inView) continue;
      for (const ax of v.axes) {
        if (c.dir === 'H' && ax.orientation === 'H' && Math.abs(ly - ax.pos) <= AXIS_TOL) hitAxes.push({ view: v.role, ...ax });
        if (c.dir === 'V' && ax.orientation === 'V' && Math.abs(lx - ax.pos) <= AXIS_TOL) hitAxes.push({ view: v.role, ...ax });
      }
    }
    axisHits.push(hitAxes);
  }
  const centerlineChains = axisHits.filter((h) => h.length > 0).length;
  const otherChains = broken.chains.length - centerlineChains;
  // ③ 结构线保护：圆环带（r±2.5px）上的墨迹属于真实结构，永不计入“断续线”
  const ringGuard = new Uint8Array(sheet.w * sheet.h);
  for (const v of allViews) {
    for (const c of v.circles) {
      const cx = c.cxGlobal;
      const cy = c.cyGlobal;
      const r = c.r;
      const x0 = Math.max(0, Math.floor(cx - r - 3));
      const x1 = Math.min(sheet.w - 1, Math.ceil(cx + r + 3));
      const y0 = Math.max(0, Math.floor(cy - r - 3));
      const y1 = Math.min(sheet.h - 1, Math.ceil(cy + r + 3));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (Math.abs(d - r) <= 2.5) ringGuard[y * sheet.w + x] = 1;
        }
      }
    }
  }
  let protectedRingPixels = 0;
  const brokenPure = new Uint8Array(broken.mask.data.length);
  for (let i = 0; i < broken.mask.data.length; i++) {
    if (!broken.mask.data[i]) continue;
    if (ringGuard[i]) protectedRingPixels++;
    else brokenPure[i] = 1;
  }

  // 标注统计（全局细线）
  const annotations = analyzeAnnotations(lw.thin, lw.thick, sheet.w, sheet.h);
  const scale = resolveScale(views, opts);

  // 诊断
  if (!lw.bimodal) warnings.push('线宽单峰：未做粗细线分离，剪影用全墨迹（尺寸线可能把视图框撑大）');
  if (broken.chains.length) {
    warnings.push(`检出 ${broken.chains.length} 段断续直线（${broken.pixels}px）：轴线/对称线 ${centerlineChains} 段（过圆心或视图对称线，只作定位、不当结构），其余 ${otherChains} 段；圆心处结构线受保护（${protectedRingPixels}px 断线像素落在圆环带，已按结构线保护）`);
  } else {
    warnings.push('未检出断续直线（虚线/点画线）：若图上存在虚线/中心线，可能被当成实体轮廓，请人工复核');
  }
  warnings.push(...(layout.notes || []));
  const secList = [
    ...Object.entries(sections.perView).filter(([, x]) => x.type !== 'none').map(([k, x]) => `${k}=${x.type}`),
    ...extras.map((e, i) => (e.section && e.section.type !== 'none' ? `extra${i}=${e.section.type}` : null)).filter(Boolean),
  ];
  if (secList.length) warnings.push(`检出剖视图：${secList.join(', ')}（剖视图不能当外形剪影；可走 --spec）`);
  else warnings.push('未检出剖面线：若图上存在"简化剖视/不画剖面线的剖视图"（如仅标 A—A），本检测无法识别，请人工确认 extras');
  if (!layout.threeViewReady) warnings.push('三视图不完整：三向求交（自动重建）不可用；可用 --spec 半自动堆叠');
  if (layout.top && extras.length) {
    const maybeSec = extras.find((e) => e.section && e.section.type !== 'none');
    if (!maybeSec) warnings.push('extras 中有未归属块，可能是剖视图/局部视图；请对照 reading.png 人工确认');
  }
  if (!scale.scaleKnown) warnings.push('比例未标定：输出以像素为单位（可用 --scale 或 --len 标定）');

  const analysis = {
    file,
    sheet: {
      w: sheet.w, h: sheet.h, threshold: sheet.threshold, inkRatio: Number(sheet.inkRatio.toFixed(4)),
      frameStripped: sheet.frameStripped, frame: sheet.frame, notes: sheet.notes,
    },
    lineWidth: {
      bimodal: lw.bimodal,
      threshold: lw.threshold,
      thickRatio: Number(lw.thickRatio.toFixed(3)),
      inkPixels: lw.ink,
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
    brokenLines: {
      chains: broken.chains.length, pixels: broken.pixels, byDir: broken.byDir,
      centerlineChains, otherChains, protectedRingPixels,
      gapMax: broken.gapMax, minRuns: broken.minRuns, minSpan: broken.minSpan,
      note: '续线（虚线/点画线）不当实体结构：停在轴线/对称线上的归为中心线；圆环带上的墨迹一律保护为结构线（不计入续线）',
    },
    diagnostics: { warnings },
    blocks: blocks.map((b) => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, w: b.w, h: b.h, area: b.area })),
    _sheet: sheet,
    _lineWidth: lw,
  };
  return analysis;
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

export function renderReadingImage(analysis) {
  return renderReadingPng(analysis, analysis.sheet.w, analysis.sheet.h, analysis._sheet.gray);
}
