// 读图阶段 4：逐视图识别（剖视、圆、轴线/对称线、断续线归类、结构线保护、标注统计）。
// 输入视图带墨迹掩膜；返回识别结果与警告，并把识别字段写回 views/extras。
import { analyzeSections } from './section.js';
import { detectCircles } from './circles.js';
import { analyzeAnnotations } from './annotations.js';

const AXIS_TOL = 3;

export function recognizeViews({ views, extras, sheet, lineWidth, broken, opts = {} }) {
  const warnings = [];
  const allViews = [...Object.values(views), ...extras].filter(Boolean);
  for (const v of allViews) {
    v.section = null;
    v.circles = [];
    v.groups = [];
  }

  const sections = analyzeSections({ front: views.front, top: views.top, side: views.side });
  for (const [role, sec] of Object.entries(sections.perView)) {
    if (views[role]) views[role].section = sec;
  }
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
  const axisHits = [];
  for (const c of broken.chains) {
    const hitAxes = [];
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
  const annotations = analyzeAnnotations(lineWidth.thin, lineWidth.thick, sheet.w, sheet.h);

  // ---- 诊断 ----
  if (!lineWidth.bimodal) warnings.push('线宽单峰：未做粗细线分离，剪影用全墨迹（尺寸线可能把视图框撑大）');
  if (broken.chains.length) {
    warnings.push(`检出 ${broken.chains.length} 段断续直线（${broken.pixels}px）：轴线/对称线 ${centerlineChains} 段（过圆心或视图对称线，只作定位、不当结构），其余 ${otherChains} 段；圆心处结构线受保护（${protectedRingPixels}px 断线像素落在圆环带，已按结构线保护）`);
  } else {
    warnings.push('未检出断续直线（虚线/点画线）：若图上存在虚线/中心线，可能被当成实体轮廓，请人工复核');
  }
  const secList = [
    ...Object.entries(sections.perView).filter(([, x]) => x.type !== 'none').map(([k, x]) => `${k}=${x.type}`),
    ...extras.map((e, i) => (e.section && e.section.type !== 'none' ? `extra${i}=${e.section.type}` : null)).filter(Boolean),
  ];
  if (secList.length) warnings.push(`检出剖视图：${secList.join(', ')}（剖视图不能当外形剪影；可走 --spec）`);
  else warnings.push('未检出剖面线：若图上存在"简化剖视/不画剖面线的剖视图"（如仅标 A—A），本检测无法识别，请人工确认 extras');

  const brokenSummary = {
    chains: broken.chains.length,
    pixels: broken.pixels,
    byDir: broken.byDir,
    centerlineChains,
    otherChains,
    protectedRingPixels,
    gapMax: broken.gapMax,
    minRuns: broken.minRuns,
    minSpan: broken.minSpan,
    note: '续线（虚线/点画线）不当实体结构：停在轴线/对称线上的归为中心线；圆环带上的墨迹一律保护为结构线（不计入续线）',
  };

  return { sections, annotations, brokenSummary, warnings, brokenPure };
}
