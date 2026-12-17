import { label } from '../core/mask.js';

// 圆特征检测：三视图里的一个圆 = 垂直于该视图的圆柱面（孔/凸台/圆角）。
// 实现：对每个墨迹像素做 PCA 估计笔画切向，切线垂线指向圆心 → 半径细扫投票（比角度扫描快）；
// 校验：圆周覆盖率 + 亚像素精修；同心圆组允许"圆内还有圆"，不再因为"圆内必须空白"把外圈全否掉。

export function houghCircles(ink, rect, opts = {}) {
  const x0 = Math.max(0, rect.x0 | 0);
  const y0 = Math.max(0, rect.y0 | 0);
  const x1 = Math.min(ink.w - 1, rect.x1 | 0);
  const y1 = Math.min(ink.h - 1, rect.y1 | 0);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw < 12 || bh < 12) return [];

  const raw = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (ink.data[y * ink.w + x]) raw.push(x, y);
    }
  }
  const nRaw = raw.length / 2;
  if (nRaw < 40) return [];
  const stride = nRaw > 40000 ? 2 : 1;

  const pts = [];
  const win = 4;
  for (let i = 0; i < nRaw; i += stride) {
    const px = raw[i * 2];
    const py = raw[i * 2 + 1];
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let n = 0;
    for (let dy = -win; dy <= win; dy++) {
      const yy = py + dy;
      if (yy < y0 || yy > y1) continue;
      for (let dx = -win; dx <= win; dx++) {
        const xx = px + dx;
        if (xx < x0 || xx > x1) continue;
        if (!ink.data[yy * ink.w + xx]) continue;
        sx += dx;
        sy += dy;
        sxx += dx * dx;
        syy += dy * dy;
        sxy += dx * dy;
        n++;
      }
    }
    if (n < 3) continue;
    const mx = sx / n;
    const my = sy / n;
    const cxx = sxx / n - mx * mx;
    const cyy = syy / n - my * my;
    const cxy = sxy / n - mx * my;
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const tx = Math.cos(theta);
    const ty = Math.sin(theta);
    pts.push(px, py, -ty, tx);
  }
  const nPts = pts.length / 4;
  if (nPts < 20) return [];

  const rMin = opts.rMin ?? Math.max(4, Math.round(Math.min(bw, bh) * 0.008));
  const rMax = opts.rMax ?? Math.round(Math.min(bw, bh) * 0.46);
  if (rMax <= rMin) return [];

  const acc = new Float32Array(bw * bh);
  const results = [];
  for (let r = rMin; r <= rMax; r++) {
    acc.fill(0);
    for (let i = 0; i < nPts; i++) {
      const px = pts[i * 4];
      const py = pts[i * 4 + 1];
      const nx = pts[i * 4 + 2];
      const ny = pts[i * 4 + 3];
      const ax = px + r * nx;
      const ay = py + r * ny;
      const ix = Math.round(ax) - x0;
      const iy = Math.round(ay) - y0;
      if (ix >= 0 && iy >= 0 && ix < bw && iy < bh) acc[iy * bw + ix]++;
      const bx = px - r * nx;
      const by = py - r * ny;
      const jx = Math.round(bx) - x0;
      const jy = Math.round(by) - y0;
      if (jx >= 0 && jy >= 0 && jx < bw && jy < bh) acc[jy * bw + jx]++;
    }
    const thr = Math.max(2, 0.012 * 2 * Math.PI * r);
    for (let y = 3; y < bh - 3; y++) {
      for (let x = 3; x < bw - 3; x++) {
        const v = acc[y * bw + x];
        if (v < thr) continue;
        let isMax = true;
        for (let dy = -2; dy <= 2 && isMax; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (acc[(y + dy) * bw + x + dx] > v) {
              isMax = false;
              break;
            }
          }
        }
        if (!isMax) continue;
        let local = 0;
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -3; dx <= 3; dx++) local += acc[(y + dy) * bw + x + dx];
        }
        const circ = 2 * Math.PI * r;
        if (local < 0.22 * circ) continue;
        results.push({ cx: x + x0, cy: y + y0, r, votes: v, local, score: local / circ });
      }
    }
  }
  results.sort((a, b) => b.score - a.score || b.local - a.local);

  const kept = [];
  const limited = results.length > 4000 ? results.slice(0, 4000) : results;
  for (const c of limited) {
    let dup = false;
    for (const k of kept) {
      const dc = Math.hypot(k.cx - c.cx, k.cy - c.cy);
      const dr = Math.abs(k.r - c.r);
      if (dc < Math.max(5, 0.35 * Math.max(k.r, c.r)) && dr < 0.3 * Math.max(k.r, c.r)) {
        dup = true;
        break;
      }
    }
    if (dup) continue;
    const cov = ringCoverage(ink, c.cx, c.cy, c.r);
    if (cov < 0.8) continue;
    const ref = refineCircle(ink, c.cx, c.cy, c.r);
    if (!ref) continue;
    c.cx = ref.cx;
    c.cy = ref.cy;
    c.r = ref.r;
    c.coverage = ref.coverage;
    kept.push(c);
    if (kept.length >= 40) break;
  }
  kept.sort((a, b) => b.coverage - a.coverage);
  return kept;
}

// 环覆盖率：圆周上有多大比例真的落在墨迹上（容差 ±1.5px）
export function ringCoverage(ink, cx, cy, r, tol = 1.5) {
  const n = Math.max(48, Math.min(240, Math.ceil(2 * Math.PI * r)));
  let hit = 0;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    let found = false;
    for (let d = -tol; d <= tol; d += 0.75) {
      const x = Math.round(cx + (r + d) * Math.cos(a));
      const y = Math.round(cy + (r + d) * Math.sin(a));
      if (x < 0 || y < 0 || x >= ink.w || y >= ink.h) continue;
      if (ink.data[y * ink.w + x]) {
        found = true;
        break;
      }
    }
    if (found) hit++;
  }
  return hit / n;
}

// 亚像素精修：沿 180 条射线找最近墨迹半径，取中位数并修正圆心
export function refineCircle(ink, cx, cy, r) {
  const n = 180;
  const rs = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let bestR = null;
    let bestD = Infinity;
    for (let d = -4; d <= 4; d += 0.25) {
      const rr = r + d;
      const x = Math.round(cx + rr * ca);
      const y = Math.round(cy + rr * sa);
      if (x < 0 || y < 0 || x >= ink.w || y >= ink.h) continue;
      if (ink.data[y * ink.w + x]) {
        if (Math.abs(d) < bestD) {
          bestD = Math.abs(d);
          bestR = rr;
        }
      }
    }
    if (bestR != null) rs.push(bestR);
  }
  if (rs.length < n * 0.6) return null;
  rs.sort((a, b) => a - b);
  const med = rs[Math.floor(rs.length / 2)];
  let sx = 0;
  let sy = 0;
  let cnt = 0;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let found = null;
    for (let d = -4; d <= 4; d += 0.5) {
      const x = Math.round(cx + (med + d) * ca);
      const y = Math.round(cy + (med + d) * sa);
      if (x < 0 || y < 0 || x >= ink.w || y >= ink.h) continue;
      if (ink.data[y * ink.w + x]) {
        found = [x, y];
        break;
      }
    }
    if (!found) continue;
    sx += found[0] - (cx + med * ca);
    sy += found[1] - (cy + med * sa);
    cnt++;
  }
  if (!cnt) return null;
  const ncx = cx + sx / cnt;
  const ncy = cy + sy / cnt;
  const cov = ringCoverage(ink, ncx, ncy, med);
  return { cx: ncx, cy: ncy, r: med, coverage: cov };
}

// 环上的点是否落在剪影内（真实孔/圆台在零件实体内部；贴边误检会跨出轮廓）
function ringInsideSilhouette(sil, cx, cy, r) {
  const n = 24;
  for (const frac of [0.5, 0.85]) {
    let inside = 0;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const x = Math.round(cx + r * frac * Math.cos(a));
      const y = Math.round(cy + r * frac * Math.sin(a));
      if (x < 0 || y < 0 || x >= sil.w || y >= sil.h) continue;
      if (sil.data[y * sil.w + x]) inside++;
    }
    if (inside < n * 0.9) return false;
  }
  return true;
}

// 视角相关的圆检测 + 校验 + 同心分组
export function detectCircles(view, opts = {}) {
  const { ink, silhouette, bbox } = view;
  const role = view.role || 'top';
  const maxDim = Math.max(bbox.w, bbox.h);
  const raw = houghCircles(ink, { x0: 0, y0: 0, x1: bbox.w - 1, y1: bbox.h - 1 }, {});
  const minCov = opts.minCov ?? (role === 'top' ? 0.85 : 0.9);
  const maxRingGaps = opts.maxRingGaps ?? 1;
  // 虚线/点画线碎段拼出的假圆：环上墨迹必须主要来自连续的实线笔画（连通域面积足够大），
  // 而不是一堆短虚线段或穿过的直线。
  const minRingComp = opts.minRingComp ?? 40;
  const minSolidSupport = opts.minSolidSupport ?? 0.65;
  const lab = label(ink, 8);
  const compArea = new Int32Array(lab.n + 1);
  for (const s of lab.stats) compArea[s.id] = s.area;
  // 环的连续性：真圆（实线画）整圈连续；虚线圆或靠碎片拼出来的假圆会有明显缺口。
  // 中心线在圆上穿过的几个像素不影响连续性（采样时只要求径向 ±1.5px 内有墨迹）。
  const ringGapStats = (c2) => {
    const n = 360;
    const hits = new Uint8Array(n);
    let covered = 0;
    for (let k = 0; k < n; k++) {
      const th = (k / n) * Math.PI * 2;
      for (let d = -1.5; d <= 1.5; d += 0.5) {
        const x = Math.round(c2.cx + (c2.r + d) * Math.cos(th));
        const y = Math.round(c2.cy + (c2.r + d) * Math.sin(th));
        if (x < 0 || y < 0 || x >= ink.w || y >= ink.h) continue;
        if (ink.data[y * ink.w + x]) { hits[k] = 1; covered++; break; }
      }
    }
    let first = -1;
    for (let k = 0; k < n; k++) if (hits[k]) { first = k; break; }
    if (first < 0) return { ringCoverage: 0, ringGaps: 1, maxRingGapDeg: 360 };
    let gaps = 0;
    let cur = 0;
    let maxGap = 0;
    for (let j = 1; j <= n; j++) {
      const k = (first + j) % n;
      if (!hits[k]) cur++;
      else if (cur > 0) { gaps++; if (cur > maxGap) maxGap = cur; cur = 0; }
    }
    return { ringCoverage: covered / n, ringGaps: gaps, maxRingGapDeg: maxGap };
  };
  const solidSupport = (c2) => {
    const n = 120;
    let total = 0;
    let solid = 0;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      let found = -1;
      for (let d = -1.5; d <= 1.5 && found < 0; d += 0.5) {
        const x = Math.round(c2.cx + (c2.r + d) * Math.cos(a));
        const y = Math.round(c2.cy + (c2.r + d) * Math.sin(a));
        if (x < 0 || y < 0 || x >= ink.w || y >= ink.h) continue;
        if (ink.data[y * ink.w + x]) found = lab.labels[y * ink.w + x];
      }
      if (found > 0) {
        total++;
        if (compArea[found] >= minRingComp) solid++;
      }
    }
    return total ? solid / total : 0;
  };
  const minFrac = opts.minFrac ?? (role === 'top' ? 0.03 : 0.045);
  const maxD = opts.maxD ?? 1.2 * maxDim;
  const cand = [];
  for (const c of raw) {
    const d = 2 * c.r;
    if ((c.coverage ?? 0) < minCov) continue;
    if (d < Math.max(0.012 * maxDim, minFrac * maxDim) || d > maxD) continue;
    if (!ringInsideSilhouette(silhouette, c.cx, c.cy, c.r)) continue;
    const support = solidSupport(c);
    if (support < minSolidSupport) continue;
    c.solidSupport = Number(support.toFixed(2));
    const rg = ringGapStats(c);
    if (rg.ringCoverage < minCov || rg.ringGaps > maxRingGaps) continue;
    c.ringCoverage = Number(rg.ringCoverage.toFixed(3));
    c.ringGaps = rg.ringGaps;
    c.maxRingGapDeg = rg.maxRingGapDeg;
    cand.push(c);
  }

  // 同心分组：圆心相近的归一组
  cand.sort((a, b) => b.r - a.r);
  const groups = [];
  for (const c of cand) {
    let bestG = null;
    for (const g of groups) {
      const dc = Math.hypot(c.cx - g.cx, c.cy - g.cy);
      if (dc <= Math.max(5, 0.06 * Math.max(c.r, g.r))) {
        if (!bestG || dc < bestG.dc) bestG = { g, dc };
      }
    }
    if (bestG) {
      const g = bestG.g;
      g.members.push(c);
      g.r = Math.max(g.r || 0, c.r);
      g.cx = g.members.reduce((s, m) => s + m.cx, 0) / g.members.length;
      g.cy = g.members.reduce((s, m) => s + m.cy, 0) / g.members.length;
    } else {
      groups.push({ cx: c.cx, cy: c.cy, r: c.r, members: [c] });
    }
  }

  // 圆内空白校验（同心圆允许：内部墨迹可由同组更小的圆环解释）
  const tol = 2.5;
  const keepGroups = [];
  for (const g of groups) {
    const sorted = g.members.slice().sort((a, b) => b.r - a.r);
    const keep = [];
    for (const c of sorted) {
      const inner = sorted.filter((o) => o !== c && o.r < c.r);
      const rr = c.r * 0.8;
      let inkN = 0;
      let all = 0;
      let residual = 0;
      const r2 = rr * rr;
      for (let dy = -Math.ceil(rr); dy <= Math.ceil(rr); dy++) {
        for (let dx = -Math.ceil(rr); dx <= Math.ceil(rr); dx++) {
          if (dx * dx + dy * dy > r2) continue;
          const x = Math.round(c.cx + dx);
          const y = Math.round(c.cy + dy);
          if (x < 0 || y < 0 || x >= ink.w || y >= ink.h) continue;
          all++;
          if (!ink.data[y * ink.w + x]) continue;
          inkN++;
          let explained = false;
          if (inner.length) {
            const px = c.cx + dx;
            const py = c.cy + dy;
            for (const o of inner) {
              const d = Math.hypot(px - o.cx, py - o.cy);
              if (Math.abs(d - o.r) <= tol) {
                explained = true;
                break;
              }
            }
          }
          if (!explained) residual++;
        }
      }
      const ratio = all ? residual / all : 1;
      if (ratio > (opts.maxInteriorRatio ?? 0.25)) continue;
      keep.push({ ...c, interiorInkRatio: Number((inkN / Math.max(1, all)).toFixed(3)) });
    }
    if (keep.length) {
      keepGroups.push({ cx: g.cx, cy: g.cy, circles: keep });
    }
  }

  // 展平 + 写 group / 全局坐标
  const circles = [];
  const outGroups = [];
  keepGroups.forEach((g, gi) => {
    g.circles.sort((a, b) => b.r - a.r);
    outGroups.push({
      group: gi,
      cx: Number(g.cx.toFixed(1)),
      cy: Number(g.cy.toFixed(1)),
      radii: g.circles.map((c) => Number((2 * c.r).toFixed(1))),
    });
    for (const c of g.circles) {
      circles.push({
        group: gi,
        cx: Number(c.cx.toFixed(1)),
        cy: Number(c.cy.toFixed(1)),
        cxGlobal: Number((c.cx + bbox.x0).toFixed(1)),
        cyGlobal: Number((c.cy + bbox.y0).toFixed(1)),
        r: Number(c.r.toFixed(1)),
        dPx: Number((2 * c.r).toFixed(1)),
        coverage: Number((c.coverage ?? 1).toFixed(3)),
        interiorInkRatio: c.interiorInkRatio,
        solidSupport: c.solidSupport,
        ringGaps: c.ringGaps,
        maxRingGapDeg: c.maxRingGapDeg,
      });
    }
  });
  return { circles, groups: outGroups };
}
