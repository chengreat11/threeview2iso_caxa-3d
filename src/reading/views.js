// 视图切分与视图掩膜。
//
// 关键（剖视图识读.md 坑 1）：相邻视图会被中心线/剖切线连成一个连通块，
// 不能直接按墨迹连通性聚类。做法：线框 → 填充成实心剪影 → 腐蚀掉细线 → 连通域 → 膨胀回包围盒。
// 视图框取「填充剪影」的包围盒（不是墨迹框）：中心线/尺寸线伸出轮廓之外，会把框撑大。
import { createMask, crop, close, open, erode, label, fillEnclosed, bbox as maskBBox } from '../core/mask.js';
import { splitByStrokeWidth } from './lines.js';

function countMask(m) {
  let c = 0;
  for (let i = 0; i < m.data.length; i++) if (m.data[i]) c++;
  return c;
}

// 填充+腐蚀切分视图块
export function splitByFill(ink) {
  const { w, h } = ink;
  const filled = fillEnclosed(ink);
  const r = Math.max(2, Math.round(Math.min(w, h) * 0.006));
  const core = erode(filled, r);
  const lab = label(core, 8);
  const minArea = w * h * 4e-4;
  const out = [];
  for (const s of lab.stats) {
    if (s.area < minArea) continue;
    out.push({
      id: s.id,
      area: s.area,
      x0: Math.max(0, s.x0 - r),
      y0: Math.max(0, s.y0 - r),
      x1: Math.min(w - 1, s.x1 + r),
      y1: Math.min(h - 1, s.y1 + r),
      w: Math.min(w - 1, s.x1 + r) - Math.max(0, s.x0 - r) + 1,
      h: Math.min(h - 1, s.y1 + r) - Math.max(0, s.y0 - r) + 1,
    });
  }
  out.sort((a, b) => b.area - a.area);
  return out;
}

// 细化一个视图块：在带边距的局部墨迹上做闭运算+填充+开运算，得到真实剪影包围盒
export function refineBlock(g, working, sheetW, sheetH, pad = 8) {
  const x0 = Math.max(0, g.x0 - pad);
  const y0 = Math.max(0, g.y0 - pad);
  const x1 = Math.min(sheetW - 1, g.x1 + pad);
  const y1 = Math.min(sheetH - 1, g.y1 + pad);
  const paddedInk = crop(working, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  let filled = fillEnclosed(close(paddedInk, 1));
  let inkCount = 0;
  let fillCount = 0;
  const count = () => {
    inkCount = 0;
    fillCount = 0;
    for (let i = 0; i < paddedInk.data.length; i++) {
      if (paddedInk.data[i]) inkCount++;
      if (filled.data[i]) fillCount++;
    }
  };
  count();
  if (fillCount < inkCount * 1.5) {
    filled = fillEnclosed(close(paddedInk, 2));
    count();
  }
  // 填充体是实心的，伸出轮廓的细中心线/尺寸线是薄突出物 → 一次开运算削掉
  const r = Math.max(3, Math.round(0.0015 * Math.max(sheetW, sheetH)));
  const core = open(filled, r);
  const bb = maskBBox(core) || maskBBox(filled);
  if (!bb) {
    return {
      ...g, paddedInk, filled, pad: { x0, y0 }, openContour: true, fillRatio: 0,
    };
  }
  const nx0 = x0 + bb.x0;
  const ny0 = y0 + bb.y0;
  const nx1 = x0 + bb.x1;
  const ny1 = y0 + bb.y1;
  return {
    ...g,
    x0: nx0,
    y0: ny0,
    x1: nx1,
    y1: ny1,
    w: nx1 - nx0 + 1,
    h: ny1 - ny0 + 1,
    paddedInk,
    filled,
    pad: { x0, y0 },
    fillRatio: fillCount / Math.max(1, inkCount),
    openContour: fillCount < inkCount * 1.05,
  };
}

// 从原图纸墨迹构建视图对象（局部坐标 = 以视图 bbox 左上角为原点的像素坐标）
export function buildView(sheet, bbox, role, extra = {}) {
  const bb = {
    x0: Math.round(bbox.x0),
    y0: Math.round(bbox.y0),
    x1: Math.round(bbox.x1),
    y1: Math.round(bbox.y1),
    w: Math.round(bbox.x1) - Math.round(bbox.x0) + 1,
    h: Math.round(bbox.y1) - Math.round(bbox.y0) + 1,
  };
  const ink = crop(sheet.ink, bb.x0, bb.y0, bb.w, bb.h);
  // 国标图线分离：粗实线=可见轮廓，细线=尺寸/剖面线/中心线
  const sw = splitByStrokeWidth(ink, {});
  const wantThick = sw.bimodal && sw.thickRatio >= 0.08 && sw.thickRatio <= 0.92;
  const r = Math.min(bb.w, bb.h) > 60 ? 2 : 1;
  // 填充辅助：紧贴 bbox 时「外部」与图像边界不连通会被误填，先补 3px 背景边框再填
  const fillWithBorder = (src) => {
    const padN = 3;
    const padded = createMask(bb.w + padN * 2, bb.h + padN * 2);
    for (let y = 0; y < bb.h; y++) {
      for (let x = 0; x < bb.w; x++) {
        if (src.data[y * bb.w + x]) padded.data[(y + padN) * padded.w + (x + padN)] = 1;
      }
    }
    let filledPad = fillEnclosed(close(padded, 1));
    const inkPx = countMask(padded);
    let fillPx = countMask(filledPad);
    if (fillPx < inkPx * 1.5) {
      filledPad = fillEnclosed(close(padded, 2));
      fillPx = countMask(filledPad);
    }
    const out = createMask(bb.w, bb.h);
    for (let y = 0; y < bb.h; y++) {
      for (let x = 0; x < bb.w; x++) {
        if (filledPad.data[(y + padN) * padded.w + (x + padN)]) out.data[y * bb.w + x] = 1;
      }
    }
    return out;
  };
  // 全墨迹剪影（保底）
  const silAll = open(fillWithBorder(ink), r);
  let silhouette = silAll;
  let usedThickOnly = false;
  let fallbackReason = null;
  if (wantThick) {
    const silThick = open(fillWithBorder(sw.thick), r);
    // 健康检查：粗线被切碎（细线 CAD 图常见）时填充会漏，剪影面积会塌掉 → 退回全墨迹
    const aT = countMask(silThick);
    const aA = countMask(silAll);
    if (aT >= 0.55 * aA && aT > 0) {
      silhouette = silThick;
      usedThickOnly = true;
    } else {
      fallbackReason = '粗细线分离后轮廓不闭合（细线 CAD 图常见），剪影退回全墨迹；可能含尺寸线，建议用 --box 框定';
    }
  }
  const useThick = usedThickOnly;
  let silArea = 0;
  for (let i = 0; i < silhouette.data.length; i++) if (silhouette.data[i]) silArea++;
  const thick = useThick ? sw.thick : ink;
  const thin = sw.bimodal ? sw.thin : createMask(bb.w, bb.h);
  const thinPixels = countMask(thin);
  return {
    role,
    bbox: bb,
    ink,
    thick,
    thin,
    silhouette,
    silhouetteArea: silArea,
    thinPixels,
    lineWidth: {
      bimodal: sw.bimodal,
      threshold: Number(sw.threshold.toFixed(2)),
      thickRatio: Number(sw.thickRatio.toFixed(3)),
      usedThickOnly: useThick,
      fallbackReason,
    },
    openContour: !!extra.openContour,
    fillRatio: extra.fillRatio ?? null,
  };
}

// 找视图块并逐个细化
export function findViews(sheet, opts = {}) {
  const { w: sheetW, h: sheetH, ink } = sheet;
  const blocks = splitByFill(ink);
  const refined = blocks.map((g) => refineBlock(g, ink, sheetW, sheetH));
  // 轮廓不闭合的图块（例如 A-A 剖视只画了三边、右边开口）填充不到位会被上面漏掉；
  // 用"墨迹连通域"兜底补回来，作为 openContour 块（通常成为 extras）。
  const closed = close(ink, 1);
  const lab = label(closed, 8);
  const extra = [];
  const overlaps = (a, b) => {
    const ox = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1);
    const oy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 1);
    return ox * oy;
  };
  for (const s of lab.stats) {
    if (s.area < sheetW * sheetH * 4e-4) continue;
    if (s.w < sheetW * 0.06 || s.h < sheetH * 0.05) continue;
    const box = { x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, w: s.w, h: s.h };
    const own = s.w * s.h;
    const hit = refined.some((g) => overlaps(box, g) > 0.25 * own ||
      (box.x0 <= g.x0 + 2 && box.y0 <= g.y0 + 2 && box.x1 >= g.x1 - 2 && box.y1 >= g.y1 - 2));
    if (hit) continue;
    extra.push({
      id: 1000 + s.id, area: s.area, ...box, openContour: true, fillRatio: null, filled: null,
    });
  }
  refined.push(...extra);
  // 过滤掉太小的（文字块/噪声）
  const usable = refined.filter((g) => g.filled && g.w > sheetW * 0.02 && g.h > sheetH * 0.02);
  return { blocks: refined, usable };
}

// 阶段 3：布局 → 视图对象（局部墨迹/剪影）。extras 为未归属块。
export function buildViewsFromLayout(sheet, layout) {
  const mk = (g, role) => buildView(sheet, g.bbox || g, role, {
    openContour: g.openContour, fillRatio: g.fillRatio,
  });
  const views = { front: null, top: null, side: null };
  for (const role of ['front', 'top', 'side']) {
    if (layout[role]) views[role] = mk(layout[role], role);
  }
  const extras = (layout.extras || []).map((g) => mk(g, 'extra'));
  return { views, extras };
}
