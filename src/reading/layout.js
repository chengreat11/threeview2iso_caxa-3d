// 读图阶段 2：视图框与布局（manual / triple / pair / topOnly / none）。
import { classifyLayout } from './classify.js';

function boxToBbox(b, sheet) {
  const [x0, y0, x1, y1] = b.map((v) => Math.round(v));
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function resolveLayout(sheet, blocks, opts = {}) {
  const boxes = opts.boxes || {};
  if (boxes.front && boxes.top && boxes.side) {
    const fb = boxToBbox(boxes.front, sheet);
    const tb = boxToBbox(boxes.top, sheet);
    const sb = boxToBbox(boxes.side, sheet);
    const topBelow = tb.y0 > fb.y1 - 2;
    const sideRight = sb.x0 > fb.x1 - 2;
    return {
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
  }
  const layout = classifyLayout(blocks || [], sheet.w, sheet.h, { ...opts, ink: sheet.ink });
  if (!layout.notes) layout.notes = [];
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
  return layout;
}
