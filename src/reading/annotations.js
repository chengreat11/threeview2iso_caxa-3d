// 标注（细线）分析：给读图结果附带一份"图上还有什么非几何信息"的清单。
// 这不是 OCR：只按形状统计细线连通域，给出文字块/长直线的数量与位置，供人核对
// （对应 国标图线.md §5.2 里"尺寸文字提取/线型识别"的过渡实现）。
import { label } from '../core/mask.js';

export function analyzeAnnotations(thin, thick, sheetW, sheetH) {
  const maxSide = Math.max(sheetW, sheetH);
  const lab = label(thin, 8);
  let textLike = 0;
  let straightLong = 0;
  let other = 0;
  const longLines = [];
  for (const s of lab.stats) {
    if (s.area < 4) continue;
    const long = Math.max(s.w, s.h);
    const short = Math.max(1, Math.min(s.w, s.h));
    const fill = s.area / (s.w * s.h);
    if (long >= 0.05 * maxSide && long / short >= 5) {
      straightLong++;
      if (longLines.length < 60) {
        longLines.push({
          x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, len: long, horizontal: s.w >= s.h,
        });
      }
    } else if (long <= 0.045 * maxSide && s.area >= 6 && fill >= 0.12) {
      textLike++;
    } else {
      other++;
    }
  }
  // 细线占比 / 粗线占比（给"线宽是否分得开"一个量化依据）
  let thinPx = 0;
  for (let i = 0; i < thin.data.length; i++) if (thin.data[i]) thinPx++;
  let thickPx = 0;
  for (let i = 0; i < thick.data.length; i++) if (thick.data[i]) thickPx++;
  return {
    thinComponents: lab.n,
    textLike,
    straightLong,
    other,
    longLines,
    thinRatio: Number((thinPx / Math.max(1, thinPx + thickPx)).toFixed(3)),
    limits: '启发式统计（非 OCR）：只区分文字块/长直线/其他；虚线、点画线、波浪线尚未单独分类',
  };
}
