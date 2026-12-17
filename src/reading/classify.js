// 视图角色判定（第一角/第三角投影的排布约束）
//
// 约束来自投影关系：
//   主视图 ↔ 俯视图：上下排布、左右对齐、宽度一致；
//   主视图 ↔ 侧视图：左右排布、上下对齐、高度一致；
//   俯视图的高度 ≈ 侧视图的宽度（都是"深度"）。
// 注：细线 CAD 图的视图框会被尺寸线撑大（尺寸线连到轮廓上，填充会泄漏），
// 所以尺寸一致性是软约束（权重 0.35），位置/对齐是硬约束。
// 找不到三元组时退一步找 (主,俯) 二元组；都不行再退回「只取俯视图」。

import { crop } from '../core/mask.js';
import { hatchStats } from './section.js';

function overlapLen(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

const cx = (b) => (b.x0 + b.x1) / 2;
const cy = (b) => (b.y0 + b.y1) / 2;

export function classifyLayout(blocks, sheetW, sheetH, opts = {}) {
  const cands = blocks.filter((s) => s.filled && s.area > sheetW * sheetH * 2e-4 && s.w > 12 && s.h > 12);
  // 剖视图不能当外形视图参与配对（剖面线判定）：标记后在配对时跳过
  if (opts.ink) {
    for (const g of cands) {
      const ink = crop(opts.ink, g.x0, g.y0, g.w, g.h);
      const st = hatchStats(ink, {});
      g.isSection = st.total >= 12 && st.perK >= 0.3 && st.asym >= 0.22;
    }
  }
  const notes = [];
  let best = null;

  // 1) 三元组：主 + 俯/仰 + 侧
  for (const f of cands) {
    if (f.isSection) continue;
    for (const t of cands) {
      if (t === f) continue;
      if (t.isSection) continue;
      const below = t.y0 >= f.y1 - 2;
      const above = t.y1 <= f.y0 + 2;
      if (!below && !above) continue;
      const maxW = Math.max(f.w, t.w);
      const dCx = Math.abs(cx(t) - cx(f));
      if (dCx > 0.3 * maxW) continue;
      const ox = overlapLen(f.x0, f.x1, t.x0, t.x1);
      if (ox < 0.45 * Math.min(f.w, t.w)) continue;
      const wErr = Math.abs(f.w - t.w) / maxW;
      if (wErr > 0.45) continue;
      for (const s of cands) {
        if (s === f || s === t) continue;
        if (s.isSection) continue;
        const right = s.x0 >= f.x1 - 2;
        const left = s.x1 <= f.x0 + 2;
        if (!right && !left) continue;
        const maxH = Math.max(f.h, s.h);
        const dCy = Math.abs(cy(s) - cy(f));
        if (dCy > 0.3 * maxH) continue;
        const oy = overlapLen(f.y0, f.y1, s.y0, s.y1);
        if (oy < 0.45 * Math.min(f.h, s.h)) continue;
        const hErr = Math.abs(f.h - s.h) / maxH;
        if (hErr > 0.45) continue;
        const depthErr = Math.abs(t.h - s.w) / Math.max(t.h, s.w);
        if (depthErr > 0.5) continue;
        const vGap = below ? t.y0 - f.y1 : f.y0 - t.y1;
        const hGap = right ? s.x0 - f.x1 : f.x0 - s.x1;
        const alignErr = dCx / maxW + dCy / maxH;
        const gapErr = 0.05 * (vGap + hGap) / Math.max(f.w, f.h);
        const err = 0.35 * wErr + 0.35 * hErr + 0.15 * depthErr + 0.5 * alignErr + gapErr;
        const score = 1 / (1 + err * 8);
        if (!best || score > best.score) {
          best = {
            kind: 'triple', front: f, top: t, side: s, topAbove: above, sideRight: right, score, err,
            relation: {
              vGap, hGap: Math.round(hGap), wErr: +wErr.toFixed(3), hErr: +hErr.toFixed(3),
              depthErr: +depthErr.toFixed(3), alignErr: +alignErr.toFixed(3),
            },
          };
        }
      }
    }
  }
  if (best && best.score < (opts.minTripleScore ?? 0.25)) best = null;

  // 2) 二元组：主+俯（无侧视图）或 主+侧（无俯视图），取分高者
  // 排布先验：主视图应在最左（如果左边还有等高且上下对齐的块，它更像主视图，当前块更可能是剖视/辅助视图）
  const hasLeftCompetitor = (f) => cands.some((g) => g !== f && g.x1 < f.x0 && Math.abs(g.h - f.h) / Math.max(g.h, f.h) <= 0.15 && Math.abs(cy(g) - cy(f)) <= 0.1 * Math.max(g.h, f.h));
  if (!best) {
    let pair = null;
    for (const f of cands) {
      for (const t of cands) {
        if (t === f) continue;
        const below = t.y0 >= f.y1 - 2;
        const above = t.y1 <= f.y0 + 2;
        if (!below && !above) continue;
        const maxW = Math.max(f.w, t.w);
        const dCx = Math.abs(cx(t) - cx(f));
        if (dCx > 0.25 * maxW) continue;
        const ox = overlapLen(f.x0, f.x1, t.x0, t.x1);
        if (ox < 0.6 * Math.min(f.w, t.w)) continue;
        const wErr = Math.abs(f.w - t.w) / maxW;
        if (wErr > 0.15) continue;
        const vGap = below ? t.y0 - f.y1 : f.y0 - t.y1;
        const err = 0.6 * wErr + 0.4 * (dCx / maxW) + 0.02 * vGap / Math.max(f.w, f.h);
        const score = (1 / (1 + err * 8)) * (hasLeftCompetitor(f) ? 0.5 : 1);
        if (!pair || score > pair.score) {
          pair = {
            kind: 'pair', front: f, top: t, side: null, topAbove: above, sideRight: true, score, err,
            relation: { vGap, wErr: +wErr.toFixed(3), dCx: Math.round(dCx) },
          };
        }
      }
      // 主 + 侧（无俯视图的图纸，如只有主视图 + 左视图）
      for (const s of cands) {
        if (s === f) continue;
        if (s.isSection) continue;
        const right = s.x0 >= f.x1 - 2;
        const left = s.x1 <= f.x0 + 2;
        if (!right && !left) continue;
        const maxH = Math.max(f.h, s.h);
        const dCy = Math.abs(cy(s) - cy(f));
        if (dCy > 0.25 * maxH) continue;
        const oy = overlapLen(f.y0, f.y1, s.y0, s.y1);
        if (oy < 0.6 * Math.min(f.h, s.h)) continue;
        const hErr = Math.abs(f.h - s.h) / maxH;
        if (hErr > 0.15) continue;
        const hGap = right ? s.x0 - f.x1 : f.x0 - s.x1;
        const err = 0.6 * hErr + 0.4 * (dCy / maxH) + 0.02 * hGap / Math.max(f.w, f.h);
        const score = (1 / (1 + err * 8)) * (hasLeftCompetitor(f) ? 0.5 : 1);
        if (!pair || score > pair.score) {
          pair = {
            kind: 'pair', front: f, top: null, side: s, topAbove: false, sideRight: right, score, err,
            relation: { hGap, hErr: +hErr.toFixed(3), dCy: Math.round(dCy) },
          };
        }
      }
    }
    if (pair && pair.score >= (opts.minPairScore ?? 0.35)) best = pair;
  }

  // 3) 退化：只取俯视图（单视图堆叠模式）
  if (!best) {
    const lower = cands.filter((g) => !g.openContour && g.y0 > sheetH * 0.35 && g.w > sheetW * 0.08 && g.h > sheetH * 0.05);
    const pool = lower.length ? lower : cands.filter((g) => !g.openContour);
    const use = (pool.length ? pool : cands).slice().sort((a, b) => b.w * b.h - a.w * a.h);
    if (use.length) {
      best = {
        kind: 'topOnly', front: null, top: use[0], side: null, topAbove: false, sideRight: true, score: 1, err: 0,
        relation: {},
      };
      notes.push('未找到标准三视图排布，退回「只取俯视图」模式');
    }
  }

  if (!best) {
    return {
      kind: 'none', front: null, top: null, side: null, extras: blocks, notes: ['未识别到可用视图块'],
      threeViewReady: false, topFlipV: true, sideFlipH: true, score: 0, err: 0, relation: {},
    };
  }
  if (best.score < (opts.minScore ?? 0.3)) notes.push(`视图配对置信度偏低（score=${best.score.toFixed(2)}）`);

  const assigned = new Set([best.front, best.top, best.side].filter(Boolean));
  const extras = blocks.filter((g) => !assigned.has(g) && g.w > 12 && g.h > 12).sort((a, b) => b.area - a.area);
  const thirdAngle = !!opts.thirdAngle;
  const adjacentIsBack = !thirdAngle;
  const topBelow = !best.topAbove;
  const topFlipV = topBelow ? adjacentIsBack : !adjacentIsBack;
  const sideFlipH = best.side ? (best.sideRight ? adjacentIsBack : !adjacentIsBack) : true;
  const threeViewReady = !!(best.front && best.top && best.side);
  if (best.kind === 'pair') {
    if (best.top && !best.side) notes.push('只配到主视图+俯视图（缺侧视图），三向求交不可用；可用 --spec 半自动堆叠');
    else if (!best.top && best.side) notes.push('只配到主视图+侧视图（缺俯视图），三向求交不可用；可用 --spec 半自动堆叠');
  }
  if (extras.length) notes.push(`有 ${extras.length} 块未归属视图（可能是剖视图/局部视图/文字块），已列入 extras`);
  return {
    kind: best.kind,
    front: best.front,
    top: best.top,
    side: best.side,
    extras,
    topAbove: best.topAbove,
    sideRight: best.sideRight,
    score: best.score,
    err: best.err,
    relation: best.relation,
    threeViewReady,
    topFlipV,
    sideFlipH,
    notes,
  };
}
