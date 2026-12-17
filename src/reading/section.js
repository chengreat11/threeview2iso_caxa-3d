// 剖视图识别（把"别再把剖视当外形视图"固化成代码）
//
// 判据（两条一起用，单条都会误判）：
//   ① 斜向连续段密度：剖面线是大量 10~20px 的平行短划，沿 45°/135° 扫描得到很多中长段；
//   ② 方向不对称度：剖面线只朝一个方向，圆弧在 45° 切点两个方向对称。
// 分型：full 全剖 / half 半剖（剖面线只在中心线一侧）/ local 局部剖（局限在一小块）/ none。
//
// 已知盲区（国标图线.md §5.3）：不画剖面线的剖视图（例如只有 A—A 字样的简化剖视）识别不出来。

function diagonalRuns(mask, dx, dy, minLen, maxLen) {
  const { w, h } = mask;
  const out = [];
  for (let y0 = 0; y0 < h; y0++) {
    for (let x0 = 0; x0 < w; x0++) {
      if (!mask.data[y0 * w + x0]) continue;
      const px = x0 - dx;
      const py = y0 - dy;
      if (px >= 0 && py >= 0 && px < w && py < h && mask.data[py * w + px]) continue;
      let n = 0;
      let x = x0;
      let y = y0;
      while (x >= 0 && y >= 0 && x < w && y < h && mask.data[y * w + x]) {
        n++;
        x += dx;
        y += dy;
      }
      if (n < minLen) continue;
      // 长于 maxLen 的 45° 直线（长剖面线/斜边）按 maxLen 切段计入，避免"长剖面线被整条丢掉"
      const pieces = n <= maxLen ? 1 : Math.ceil(n / maxLen);
      for (let p = 0; p < pieces; p++) {
        const mid = ((p + 0.5) * n) / pieces;
        out.push({ len: n / pieces, cx: x0 + (mid - 0.5) * dx, cy: y0 + (mid - 0.5) * dy });
      }
    }
  }
  return out;
}

export function hatchStats(mask, opts = {}) {
  const minLen = opts.minLen ?? 8;
  const maxLen = opts.maxLen ?? 40;
  const a = diagonalRuns(mask, 1, 1, minLen, maxLen);
  const b = diagonalRuns(mask, 1, -1, minLen, maxLen);
  const total = a.length + b.length;
  const area = Math.max(1, mask.w * mask.h);
  const dominant = a.length >= b.length ? a : b;
  const perK = total / (area / 1000);
  const asym = total ? Math.abs(a.length - b.length) / total : 0;
  return { a, b, total, dominant, perK, asym, angleDeg: a.length >= b.length ? 45 : 135 };
}

// 沿剖面线垂直方向把短划分组：真正的剖面线是一族等距平行线（≥4 条），
// 斜边/圆弧造成的伪斜向段只有一两条「线」，靠这一条把它们排掉。
function parallelLineStats(runs, angleDeg) {
  if (!runs.length) return { lines: 0, regular: 0, spacing: 0 };
  const dy = angleDeg === 45 ? 1 : -1;
  const ux = 1 / Math.SQRT2;
  const uy = dy / Math.SQRT2;
  const ts = runs.map((r) => -r.cx * uy + r.cy * ux).sort((a, b) => a - b);
  const clusters = [];
  for (const t of ts) {
    const last = clusters[clusters.length - 1];
    if (!last || t - last.max > 2.5) clusters.push({ sum: t, n: 1, max: t });
    else { last.sum += t; last.n++; last.max = t; }
  }
  const centers = clusters.map((c) => c.sum / c.n);
  const lines = centers.length;
  if (lines < 2) return { lines, regular: 0, spacing: 0 };
  const gaps = [];
  for (let i = 1; i < centers.length; i++) gaps.push(centers[i] - centers[i - 1]);
  const sorted = gaps.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const ok = gaps.filter((g) => g >= 0.6 * med && g <= 1.4 * med).length / gaps.length;
  return { lines, regular: Number(ok.toFixed(2)), spacing: Number(med.toFixed(1)) };
}

const TYPE_CN = {
  none: '未检出剖视', full: '全剖视', half: '半剖视', local: '局部剖视',
};
export function sectionLabel(t) {
  return TYPE_CN[t] || t;
}

// 剖面线按 GB/T 4457.5 是"细实线"。线宽双峰时分出细线掩膜后优先用它：
// 粗轮廓（45° 斜边、大圆弧）产生的 45°/135° 长段不会再被误算成剖面线
// （实测：摇臂俯视图用全墨迹会把斜臂 + 圆的斜向段误判成全剖，用细线掩膜为 0 段）。
export function hatchMaskOf(view) {
  const hasThin = view.lineWidth && view.lineWidth.bimodal && (view.thinPixels ?? 0) > 0;
  return hasThin ? view.thin : view.ink;
}

export function classifySection(view, opts = {}) {
  const src = opts.mask || hatchMaskOf(view); // 必须用线稿：剖面线在内部，填充成剪影就被盖掉
  const st = hatchStats(src, opts);
  const minPerK = opts.minPerK ?? 0.3;
  const minAsym = opts.minAsym ?? 0.22;
  const minRuns = opts.minRuns ?? 12;
  const pl = parallelLineStats(st.dominant, st.angleDeg);
  const lines = pl.lines;
  const minLines = opts.minLines ?? 4;
  const minRegular = opts.minRegular ?? 0.7;
  const base = {
    runs: st.total, perK: Number(st.perK.toFixed(3)), asym: Number(st.asym.toFixed(3)),
    angleDeg: st.angleDeg, minPerK, minAsym, lines, minLines, regular: pl.regular, spacing: pl.spacing,
    source: src === view.ink ? 'ink' : 'thin',
  };
  let isSection = st.total >= minRuns && st.perK >= minPerK && st.asym >= minAsym && lines >= minLines && pl.regular >= minRegular;
  if (!isSection && src !== view.ink) {
    // 兜底：若剖面线在扫描件里被归到粗线（细线掩膜几乎为空），用全墨迹 + 更严阈值再看一次
    if (st.total < minRuns) {
      const st2 = hatchStats(view.ink, opts);
      const base2 = {
        runs: st2.total, perK: Number(st2.perK.toFixed(3)), asym: Number(st2.asym.toFixed(3)),
        angleDeg: st2.angleDeg, source: 'ink-fallback',
      };
      const pl2 = parallelLineStats(st2.dominant, st2.angleDeg);
      if (st2.total >= minRuns && st2.perK >= (opts.fallbackPerK ?? 0.5) && st2.asym >= (opts.fallbackAsym ?? 0.32) && pl2.lines >= minLines && pl2.regular >= minRegular) {
        return classifyFromRuns(view.ink, st2, { ...base2, minPerK, minAsym, lines: pl2.lines, minLines, regular: pl2.regular, spacing: pl2.spacing });
      }
      return { type: 'none', ...base, inkFallback: base2 };
    }
  }
  if (!isSection) return { type: 'none', ...base };
  return classifyFromRuns(src, st, base);
}

function classifyFromRuns(src, st, base) {

  const pts = st.dominant;
  let minX = Infinity;
  let maxX = -1;
  let minY = Infinity;
  let maxY = -1;
  let left = 0;
  let right = 0;
  for (const p of pts) {
    if (p.cx < src.w / 2) left++;
    else right++;
    if (p.cx < minX) minX = p.cx;
    if (p.cx > maxX) maxX = p.cx;
    if (p.cy < minY) minY = p.cy;
    if (p.cy > maxY) maxY = p.cy;
  }
  const widthFrac = (maxX - minX + 1) / src.w;
  const heightFrac = (maxY - minY + 1) / src.h;
  const areaFrac = widthFrac * heightFrac;
  const skew = Math.abs(left - right) / Math.max(1, left + right);
  let type = 'full';
  if (areaFrac < 0.35) type = 'local';
  else if (skew > 0.45 && widthFrac < 0.85) type = 'half';
  return {
    type, ...base, left, right, skew: Number(skew.toFixed(3)),
    widthFrac: Number(widthFrac.toFixed(3)), heightFrac: Number(heightFrac.toFixed(3)),
    bbox: { x0: minX, y0: minY, x1: maxX, y1: maxY },
  };
}

// 统一判定：blocking = 不能当剪影参与三向求交的视图
export function analyzeSections(views) {
  const out = { perView: {}, any: false, blocking: [] };
  for (const [role, v] of Object.entries(views)) {
    if (!v) continue;
    const r = classifySection(v);
    out.perView[role] = r;
    if (r.type !== 'none') out.any = true;
    if (r.type === 'full' || r.type === 'half') out.blocking.push(role);
    else if (r.type === 'local' && role !== 'top') out.blocking.push(role);
  }
  return out;
}
