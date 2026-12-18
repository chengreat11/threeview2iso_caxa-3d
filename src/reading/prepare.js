// 读图阶段 1：加载图纸 + 线宽分离 + 断续线检测。
import { loadSheet } from '../io/loader.js';
import { splitByStrokeWidth } from './lines.js';
import { detectBrokenLines } from './brokenLines.js';

export function prepareDrawing(file, opts = {}) {
  const sheet = loadSheet(file, opts);
  // 国标粗细线分离：粗实线=可见轮廓，细线=尺寸/剖面线/中心线
  const lineWidth = splitByStrokeWidth(sheet.ink, {});
  // 虚线/点画线（断续直线）：从实体墨迹里剔除，只保留连续轮廓再切视图/填剪影/找圆
  const broken = detectBrokenLines(lineWidth.thinRaw, {});
  return { sheet, lineWidth, broken };
}
