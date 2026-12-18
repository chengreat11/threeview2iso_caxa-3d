// OCCT（OpenCASCADE）精确几何后端：消费规范化特征 IR，构建 B-rep 实体并导出 STEP。
//
// 与体素后端不同，这里支持任意轴的 prism（包括沿 X / Y 的拉伸）、圆柱与布尔运算，
// 输出是精确曲面/平面实体（STEP AP214），可直接用于模型提交。
// 依赖 replicad + replicad-opencascadejs（WASM），只在真正需要 STEP 时懒加载。
import fs from 'node:fs';
import path from 'node:path';
import { preflightIR } from '../model/ir.js';
import { ensureCCWProfile } from '../model/profile.js';

let enginePromise = null;

async function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [R, ocMod] = await Promise.all([
        import('replicad'),
        import('replicad-opencascadejs'),
      ]);
      const sink = (s) => { if (process.env.TVI_STEP_DEBUG) process.stderr.write(s + '\n'); };
      const oc = await ocMod.default({ print: sink, printErr: sink });
      R.setOC(oc);
      return R;
    })();
  }
  return enginePromise;
}

// OCCT 后端能力：IR 的三种形状都支持（prism 支持 X/Y/Z 任意轴）。
export const occtCapabilities = {
  name: 'occt',
  check(shape) {
    if (!shape || !shape.type) return { ok: false, reason: '缺少形状定义' };
    if (shape.type === 'box') return { ok: true };
    if (shape.type === 'cylinder') {
      if (!(Number(shape.r) > 0)) return { ok: false, reason: '圆柱半径必须为正' };
      return { ok: true };
    }
    if (shape.type === 'prism') {
      if (!['X', 'Y', 'Z'].includes(shape.axis)) return { ok: false, reason: `未知拉伸轴 ${shape.axis}` };
      if (!Array.isArray(shape.profile) || shape.profile.length < 3) return { ok: false, reason: '轮廓至少需要 3 点' };
      return { ok: true };
    }
    return { ok: false, reason: `OCCT 后端不支持形状 ${shape.type}` };
  },
  limitations: [
    '草图为直线段 + 圆弧段（cut_slot/add_arch 的圆弧为真实圆弧拉伸）；不支持自由曲面/样条轮廓',
    '布尔运算为 OCCT 通用布尔，要求输入为合法闭合实体',
  ],
};

// 仅清理纯点列（用于剪影环）；方向由 prismSolid 统一处理
function cleanPointLoop(profile) {
  const out = [];
  for (const p of profile) {
    if (!Array.isArray(p)) throw new Error('纯点轮廓只接受 [u,v] 点');
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('轮廓点必须是有限数字');
    if (out.length) {
      const last = out[out.length - 1];
      if (Math.abs(last[0] - x) < 1e-9 && Math.abs(last[1] - y) < 1e-9) continue;
    }
    out.push([x, y]);
  }
  if (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) out.pop();
  }
  if (out.length < 3) throw new Error('轮廓至少需要 3 个不重合点');
  return out;
}

function pointInPolygon(pts, x, y) {
  let inside = false;
  for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
    const xa = pts[a][0];
    const ya = pts[a][1];
    const xb = pts[b][0];
    const yb = pts[b][1];
    if ((ya > y) !== (yb > y) && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) inside = !inside;
  }
  return inside;
}

const DEG = Math.PI / 180;

function arcPoint(arc, angleDeg) {
  return [arc[0] + arc[2] * Math.cos(angleDeg * DEG), arc[1] + arc[2] * Math.sin(angleDeg * DEG)];
}

// 混合轮廓（点 + 圆弧）→ replicad Drawing（真实圆弧，不离散）
function profileDrawing(R, profile) {
  let pen = null;
  let cur = null;
  const moveTo = (p) => {
    const q = [Number(p[0]), Number(p[1])];
    if (!pen) {
      pen = R.draw(q);
      cur = q;
    } else if (Math.hypot(cur[0] - q[0], cur[1] - q[1]) > 1e-9) {
      pen = pen.lineTo(q);
      cur = q;
    }
  };
  for (const el of profile) {
    if (Array.isArray(el)) {
      moveTo(el);
    } else if (el && Array.isArray(el.arc)) {
      const arc = el.arc.map(Number);
      const [cx, cy, r, a0, a1] = arc;
      if (!(r > 0)) throw new Error(`圆弧半径必须为正（收到 ${r}）`);
      const sweep = a1 - a0;
      const start = arcPoint(arc, a0);
      const end = arcPoint(arc, a1);
      const mid = arcPoint(arc, a0 + sweep / 2);
      moveTo(start);
      pen = pen.threePointsArcTo(end, mid);
      cur = end;
    } else {
      throw new Error(`未知轮廓元素：${JSON.stringify(el)}`);
    }
  }
  if (!pen) throw new Error('轮廓为空');
  return pen.close();
}

function prismSolid(R, profile, plane, origin, length) {
  if (!(length > 0)) throw new Error(`拉伸长度必须为正（收到 ${length}）`);
  const oriented = ensureCCWProfile(profile);
  return profileDrawing(R, oriented).sketchOnPlane(plane, origin).extrude(length);
}

function prismFromIR(R, shape) {
  const [a0, a1] = shape.range[0] <= shape.range[1] ? shape.range : [shape.range[1], shape.range[0]];
  const len = a1 - a0;
  if (shape.axis === 'Z') return prismSolid(R, shape.profile, 'XY', a0, len);
  if (shape.axis === 'X') return prismSolid(R, shape.profile, 'YZ', a0, len);
  // XZ 平面的法向是 -Y：草图位于 y = -origin，向 -Y 拉伸；用 origin=-a1 得到 [a0,a1]
  if (shape.axis === 'Y') return prismSolid(R, shape.profile, 'XZ', -a1, len);
  throw new Error(`未知拉伸轴 ${shape.axis}`);
}

function cylinderFromIR(R, shape) {
  const { p0, p1, r } = shape;
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const h = Math.hypot(d[0], d[1], d[2]);
  if (!(h > 0)) throw new Error('圆柱轴线长度为 0');
  const dir = [d[0] / h, d[1] / h, d[2] / h];
  return R.makeCylinder(Number(r), h, p0.slice(), dir);
}

function shapeToSolid(R, shape) {
  if (shape.type === 'box') {
    const min = shape.min.map((v, i) => Math.min(Number(v), Number(shape.max[i])));
    const max = shape.min.map((v, i) => Math.max(Number(v), Number(shape.max[i])));
    return R.makeBox(min, max);
  }
  if (shape.type === 'cylinder') return cylinderFromIR(R, shape);
  if (shape.type === 'prism') return prismFromIR(R, shape);
  throw new Error(`OCCT 后端不支持形状 ${shape.type}`);
}

function baseToSolid(R, base, dims) {
  if (!base || !(Number(base.height) > 0)) return null;
  const h = Number(base.height);
  if (base.profile === 'rect') {
    return R.makeBox([0, 0, 0], [dims.X, dims.Y, h]);
  }
  const loops = (base.contours || []).map((loop) => cleanPointLoop(loop));
  if (!loops.length) throw new Error('baseProfile=silhouette 需要 base.contours（闭合轮廓）');
  // 嵌套深度为奇数的是孔（内环）
  const depth = loops.map((loop, i) => {
    const [px, py] = loop[0];
    let d = 0;
    loops.forEach((other, j) => {
      if (i !== j && pointInPolygon(other, px, py)) d++;
    });
    return d;
  });
  let solid = null;
  loops.forEach((loop, i) => {
    if (depth[i] % 2 !== 0) return;
    const s = prismSolid(R, loop, 'XY', 0, h);
    solid = solid ? solid.fuse(s) : s;
  });
  loops.forEach((loop, i) => {
    if (depth[i] % 2 === 0) return;
    const hole = prismSolid(R, loop, 'XY', 0, h);
    if (!solid) throw new Error('剪影轮廓只有孔、没有外环');
    solid = solid.cut(hole);
  });
  return solid;
}

function bboxOf(shape) {
  const b = shape.boundingBox.bounds;
  const clean = (v) => (Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6)));
  return {
    min: b[0].map(clean),
    max: b[1].map(clean),
    size: b[1].map((v, i) => clean(v - b[0][i])),
  };
}

// 按 IR 构建精确实体（返回 OCCT 对象与包围盒）。主要用于 STEP 导出与尺寸核对。
export async function buildSolidFromIR(ir, opts = {}) {
  const R = await loadEngine();
  const pf = preflightIR(ir, occtCapabilities);
  if (!pf.ok) {
    throw new Error(`OCCT 后端不支持：${pf.unsupported.map((u) => `${u.id} ${u.reason}`).join('；')}`);
  }
  let solid = baseToSolid(R, ir.base, ir.dims);
  const steps = [];
  for (const f of ir.features) {
    const tool = shapeToSolid(R, f.shape);
    if (!solid) {
      if (f.op !== 'add') throw new Error(`特征 ${f.id} 是减料，但此前没有主体实体`);
      solid = tool;
    } else if (f.op === 'add') {
      solid = solid.fuse(tool);
    } else if (f.op === 'cut') {
      solid = solid.cut(tool);
    } else {
      throw new Error(`特征 ${f.id} 的 op 非法：${f.op}`);
    }
    steps.push(f.id);
  }
  if (!solid) throw new Error('IR 里没有任何可建模的特征');
  const bbox = bboxOf(solid);
  const volume = (() => {
    try {
      const v = Number(R.measureVolume(solid));
      return Number.isFinite(v) ? v : null;
    } catch {
      return null;
    }
  })();
  return { R, solid, bbox, volume, steps };
}

// 导出 STEP（AP214）并做回读校验（重新导入 STEP 比较包围盒）。
export async function exportStepFromIR(ir, file, opts = {}) {
  const { R, solid, bbox, volume, steps } = await buildSolidFromIR(ir, opts);
  const blob = R.exportSTEP([{ shape: solid, color: '#b8c0cc' }], { unit: 'MM', modelUnit: 'MM' });
  const buf = Buffer.from(await blob.arrayBuffer());
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
  const header = buf.subarray(0, 32).toString('ascii');
  if (!header.includes('ISO-10303-21')) throw new Error('STEP 导出结果不是有效的 ISO-10303-21 文件');

  let verify = null;
  if (opts.verify !== false) {
    const imported = await R.importSTEP(new Blob([buf]));
    const got = bboxOf(imported);
    const tol = opts.tolerance ?? 0.01;
    const worst = Math.max(
      ...got.min.map((v, i) => Math.abs(v - bbox.min[i])),
      ...got.max.map((v, i) => Math.abs(v - bbox.max[i])),
    );
    verify = {
      pass: worst <= tol,
      roundTrip: true,
      tolerance: tol,
      expected: bbox,
      imported: got,
      worstCornerDeviation: worst,
    };
  }

  return {
    file: target,
    bytes: buf.length,
    bbox,
    volume,
    steps,
    verify,
    format: 'STEP AP214',
  };
}

// 仅用于校验/测试：读回 STEP 并返回包围盒。
export async function measureStepFile(file) {
  const R = await loadEngine();
  const buf = fs.readFileSync(file);
  const shape = await R.importSTEP(new Blob([buf]));
  return bboxOf(shape);
}
