// 比例标定：--scale mm/px 或 --len front.w=160（某个视图的已知实长）或未标定（px 为单位）。

export function resolveScale(views, opts = {}) {
  if (opts.scale) {
    const s = Number(opts.scale);
    if (!(s > 0)) return { mmPerPx: null, scaleKnown: false, how: `--scale "${opts.scale}" 非法` };
    return { mmPerPx: s, scaleKnown: true, how: `命令行 --scale ${s} mm/px` };
  }
  if (opts.len) {
    const spec = String(opts.len).trim();
    const eq = spec.indexOf('=');
    const key = (eq >= 0 ? spec.slice(0, eq) : 'front.w').trim();
    const mm = parseFloat(eq >= 0 ? spec.slice(eq + 1) : spec);
    if (!Number.isFinite(mm) || mm <= 0) {
      return { mmPerPx: null, scaleKnown: false, how: `无法解析 --len "${spec}"（应形如 front.w=160 或 top.w=62）` };
    }
    const px = {
      'front.w': views.front?.bbox.w ?? views.top?.bbox.w,
      'front.h': views.front?.bbox.h ?? views.top?.bbox.h,
      'top.w': views.top?.bbox.w,
      'top.h': views.top?.bbox.h,
      'side.w': views.side?.bbox.w ?? views.top?.bbox.w,
      'side.h': views.side?.bbox.h ?? views.top?.bbox.h,
    }[key];
    if (!px) {
      return { mmPerPx: null, scaleKnown: false, how: `未知的 --len 目标 "${key}"（可选 front.w/front.h/top.w/top.h/side.w/side.h）` };
    }
    return { mmPerPx: mm / px, scaleKnown: true, how: `--len ${key}=${mm} mm，对应 ${px.toFixed(1)} px` };
  }
  return { mmPerPx: null, scaleKnown: false, how: '未标定比例（输出以像素为单位，比例待定）' };
}
