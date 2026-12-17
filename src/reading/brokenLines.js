// 虚线 / 点画线（断续直线）识别：把"看起来像线段、其实是虚线/中心线"的墨迹标出来。
//
// 为什么必须做：扫描/压缩后的点画线（轴线/对称中心线/剖切线）与虚线（不可见轮廓）都是
// "同一条直线上断续的短划"。当成实体轮廓会：① 把视图框撑大、填充剪影漏进假区域；
// ② 几段虚线/点画线凑在一起被 Hough 误判成圆/孔。
//
// 判据（沿直线方向逐条扫描）：
//   - 先在"垂直方向"±1px 容忍一次（扫描件/抗锯齿会让 1px 细线抖动，避免把连续线切成碎段）；
//   - 把间隙 ≤1px 的碎段并回同一段；真正的"断续"要间隙 ≥2px 且 ≤ gapMax；
//   - 同一直线上 ≥ minRuns 段、总跨度 ≥ minSpan 才算一条虚线/点画线。
// 命中的墨迹从"实体墨迹"里剔除（剪影 / 圆检测都不再用它们），并在结果里单独计数。

export function detectBrokenLines(mask, opts = {}) {
  const { w, h } = mask;
  const maxSide = Math.max(w, h);
  const gapMax = opts.gapMax ?? Math.max(3, Math.round(0.008 * maxSide));
  const minRuns = opts.minRuns ?? 3;
  const minSpan = opts.minSpan ?? Math.max(20, Math.round(0.05 * maxSide));
  const out = { w, h, data: new Uint8Array(w * h) };
  const chains = [];
  const dirs = [
    [1, 0, 0, 1, 'H'],
    [0, 1, 1, 0, 'V'],
    [1, 1, 1, -1, 'D+'],
    [1, -1, 1, 1, 'D-'],
  ];
  const hit = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    return !!mask.data[y * w + x];
  };
  for (const [dx, dy, pdx, pdy, name] of dirs) {
    // 垂直方向 ±1 的容忍掩膜
    const work = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (hit(x, y) || hit(x - pdx, y - pdy) || hit(x + pdx, y + pdy)) work[y * w + x] = 1;
      }
    }
    for (let y0 = 0; y0 < h; y0++) {
      for (let x0 = 0; x0 < w; x0++) {
        const px = x0 - dx;
        const py = y0 - dy;
        if (px >= 0 && py >= 0 && px < w && py < h) continue; // 每条直线只扫一次
        const runs = [];
        let cur = null;
        let idx = 0;
        for (let x = x0, y = y0; x >= 0 && y >= 0 && x < w && y < h; x += dx, y += dy, idx++) {
          if (work[y * w + x]) {
            if (!cur) cur = { s: idx, e: idx };
            else cur.e = idx;
          } else if (cur) {
            runs.push(cur);
            cur = null;
          }
        }
        if (cur) runs.push(cur);
        if (!runs.length) continue;
        // 先把 ≤1px 的碎间隙并成一段
        const merged = [];
        for (const r of runs) {
          const last = merged[merged.length - 1];
          if (last && r.s - last.e - 1 <= 1) last.e = r.e;
          else merged.push({ s: r.s, e: r.e });
        }
        if (merged.length < minRuns) continue;
        const flushChain = (chain) => {
          if (chain.length < minRuns) return;
          const span = chain[chain.length - 1].e - chain[0].s + 1;
          if (span < minSpan) return;
          // 规则性：真正的虚线/点画线是“等距短划”，压缩造成的断口大小不一、长短不一。
          const gapsArr = [];
          for (let i = 1; i < chain.length; i++) gapsArr.push(chain[i].s - chain[i - 1].e - 1);
          const gapSum = gapsArr.reduce((a, b) => a + b, 0);
          if (gapSum < span * 0.05) return;
          const gs = gapsArr.slice().sort((a, b) => a - b);
          const gMed = gs[Math.floor(gs.length / 2)];
          if (gMed < 2) return;
          const gReg = gapsArr.filter((g) => g >= gMed * 0.6 && g <= gMed * 1.4).length / gapsArr.length;
          const runLens = chain.map((r) => r.e - r.s + 1).sort((a, b) => a - b);
          const rMed = runLens[Math.floor(runLens.length / 2)];
          const rReg = chain.filter((r) => {
            const L = r.e - r.s + 1;
            return L >= Math.max(1, rMed * 0.4) && L <= rMed * 2.2;
          }).length / chain.length;
          if (gReg < 0.7 || rReg < 0.7) return;
          for (const r of chain) {
            for (let k = r.s; k <= r.e; k++) {
              const xx = x0 + k * dx;
              const yy = y0 + k * dy;
              for (const [ox, oy] of [[0, 0], [pdx, pdy], [-pdx, -pdy]]) {
                const sx = xx + ox;
                const sy = yy + oy;
                if (sx >= 0 && sy >= 0 && sx < w && sy < h && mask.data[sy * w + sx]) out.data[sy * w + sx] = 1;
              }
            }
          }
          const s0 = chain[0].s;
          const e0 = chain[chain.length - 1].e;
          const sx0 = x0 + s0 * dx; const sy0 = y0 + s0 * dy;
          const ex0 = x0 + e0 * dx; const ey0 = y0 + e0 * dy;
          chains.push({ dir: name, runs: chain.length, span, x0: sx0, y0: sy0, x1: ex0, y1: ey0 });
        };
        let chain = [merged[0]];
        for (let i = 1; i < merged.length; i++) {
          const gap = merged[i].s - merged[i - 1].e - 1;
          if (gap <= gapMax) chain.push(merged[i]);
          else {
            flushChain(chain);
            chain = [merged[i]];
          }
        }
        flushChain(chain);
      }
    }
  }
  let pixels = 0;
  for (let i = 0; i < out.data.length; i++) if (out.data[i]) pixels++;
  const byDir = { H: 0, V: 0, 'D+': 0, 'D-': 0 };
  for (const c of chains) byDir[c.dir]++;
  return {
    mask: out, chains, pixels, byDir, gapMax, minRuns, minSpan,
  };
}
