// 交付物写出：读图结果（reading.json / reading.png）与建模结果（model.json / model.obj / axonometric.png / prompt.md）。
import fs from 'node:fs';
import path from 'node:path';
import { serializeReading, renderReadingImage } from '../reading/index.js';
import { writePNG } from '../core/image.js';
import { meshToOBJ } from '../model/mesh.js';
import { buildPrompt } from './prompt.js';
import { buildCaxaGuide } from './caxaGuide.js';
import { SCHEMA_VERSION, IR_VERSION } from '../schema.js';
import { featureSummary } from '../model/ir.js';
import { planFromSpec } from '../model/planner.js';

export function writeReading(analysis, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'reading.json');
  fs.writeFileSync(jsonPath, JSON.stringify(serializeReading(analysis), null, 2));
  const pngPath = path.join(outDir, 'reading.png');
  writePNG(pngPath, renderReadingImage(analysis));
  return { json: jsonPath, png: pngPath };
}

// 建模交付物
export function writeBuild({ spec, ir, vox, mesh, isoCanvas, meta }, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  if (!ir && spec) ir = planFromSpec(spec, { dims: { X: vox.dims.X, Y: vox.dims.Y, Z: spec.z.total } }).ir;
  const recipe = buildRecipe(ir);
  const modelJson = {
    schemaVersion: SCHEMA_VERSION,
    irVersion: IR_VERSION,
    name: spec.name,
    units: meta.units,
    scale: meta.scale,
    dims: {
      X: Number(vox.dims.X.toFixed(2)),
      Y: Number(vox.dims.Y.toFixed(2)),
      Z: Number(vox.dims.Z.toFixed(2)),
    },
    grid: { nx: vox.nx, ny: vox.ny, nz: vox.nz, step: Number(vox.step.toFixed(3)) },
    z: spec.z,
    baseProfile: spec.baseProfile,
    volume: Number((vox.volume / 1000).toFixed(1)),
    volumeUnit: 'cm³',
    faceCount: mesh.count,
    features: spec.features,
    ...(spec.params && Object.keys(spec.params).length ? { params: spec.params } : {}),
    ir,
    recipe,
    source: meta.source,
    diagnostics: meta.diagnostics,
    irWarnings: meta.irWarnings || [],
  };
  const modelPath = path.join(outDir, 'model.json');
  fs.writeFileSync(modelPath, JSON.stringify(modelJson, null, 2));
  const objPath = path.join(outDir, 'model.obj');
  fs.writeFileSync(objPath, meshToOBJ(mesh.quads, spec.name));
  const axoPath = path.join(outDir, meta.isoName || 'axonometric.png');
  writePNG(axoPath, isoCanvas);
  const promptPath = path.join(outDir, 'prompt.md');
  fs.writeFileSync(promptPath, buildPrompt(spec, modelJson, recipe));
  const caxaPath = path.join(outDir, 'caxa-guide.md');
  fs.writeFileSync(caxaPath, buildCaxaGuide(spec, modelJson, recipe, ir));
  return { json: modelPath, obj: objPath, axonometric: axoPath, prompt: promptPath, caxaGuide: caxaPath };
}

// recipe 只由 IR 生成（展示用；真正的执行以 IR + 后端能力为准）。
export function buildRecipe(ir) {
  const steps = [];
  if (ir.base && Number(ir.base.height) > 0) {
    steps.push({
      op: 'extrude_profile',
      desc: ir.base.profile === 'rect'
        ? `底板：矩形 ${ir.dims.X}×${ir.dims.Y} 拉伸 Z 0~${ir.base.height}`
        : `底板：按俯视剪影（含槽/缺口，${(ir.base.contours || []).length} 环）拉伸 Z 0~${ir.base.height}`,
      params: ir.base,
    });
  }
  for (const f of ir.features) {
    steps.push({
      op: f.sourceType || f.shape.type,
      desc: `${f.label ? f.label + '：' : ''}${featureSummary(f)}`,
      params: f,
    });
  }
  return steps;
}
