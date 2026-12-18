// 半自动堆叠建模：读图（取俯视图剪影 + 比例）→ spec 体素化 → 网格/轴测图/任务书。
import fs from 'node:fs';
import path from 'node:path';
import { readDrawing } from './reading/index.js';
import { normalizeSpec } from './model/spec.js';
import { planFromSpec } from './model/planner.js';
import { voxelizeIR } from './model/voxel.js';
import { voxelToMesh } from './model/mesh.js';
import { renderIso } from './render/iso.js';
import { writeBuild, writeReading } from './output/index.js';

export function buildFromSpec(imageFile, specInput, opts = {}) {
  const raw = typeof specInput === 'string' ? JSON.parse(fs.readFileSync(specInput, 'utf8')) : specInput;
  const spec = normalizeSpec(raw, opts);
  const analysis = readDrawing(imageFile, opts);
  const top = analysis.views.top;
  if (!top) {
    throw new Error('没有识别到俯视图：请用 --box top=x0,y0,x1,y1 指定俯视图区域');
  }
  const mmPerPx = analysis.scale.mmPerPx ?? 1;
  const dims = {
    X: top.bbox.w * mmPerPx,
    Y: top.bbox.h * mmPerPx,
    Z: spec.z.total,
  };
  const plan = planFromSpec(spec, { dims, silhouette: top.silhouette, outlineEpsilonPx: opts.outlineEpsilonPx ?? 0.75 });
  const ir = plan.ir;
  const vox = voxelizeIR(ir, { res: opts.res ?? 180, silhouette: top.silhouette });
  vox.spec = spec;
  vox.topView = top;
  const mesh = voxelToMesh(vox);
  const view = opts.view || 'iso';
  const tags = view.split('-').slice(1).join('');
  const mirrorX = tags.includes('x');
  const mirrorY = tags.includes('y');
  const isoCanvas = renderIso(mesh.quads, {
    width: opts.width ?? 1500, height: opts.height ?? 1050,
    dims: vox.dims, mirrorX, mirrorY,
  });
  const outDir = opts.out || path.join('out', path.basename(imageFile, path.extname(imageFile)));
  const meta = {
    units: analysis.scale.scaleKnown ? (spec.units === 'px' ? 'mm' : spec.units) : 'px',
    scale: analysis.scale,
    source: {
      image: imageFile,
      spec: typeof specInput === 'string' ? specInput : '(inline)',
      topBbox: top.bbox,
      usedThickOnly: top.lineWidth.usedThickOnly,
    },
    diagnostics: { warnings: analysis.diagnostics.warnings },
    irWarnings: plan.warnings,
    isoName: view === 'iso' ? 'axonometric.png' : `axonometric-${view}.png`,
  };
  fs.mkdirSync(outDir, { recursive: true });
  const files = writeBuild({ spec, ir, vox, mesh, isoCanvas, meta }, outDir);
  // 读图诊断也一并留下，便于复核（不覆盖已有 reading.json 时也写）
  writeReading(analysis, outDir);
  return { analysis, spec, ir, vox, mesh, isoCanvas, outDir, files };
}
