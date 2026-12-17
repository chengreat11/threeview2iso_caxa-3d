// 交付物写出：读图结果（reading.json / reading.png）与建模结果（model.json / model.obj / axonometric.png / prompt.md）。
import fs from 'node:fs';
import path from 'node:path';
import { serializeReading, renderReadingImage } from '../reading/index.js';
import { writePNG } from '../core/image.js';
import { meshToOBJ } from '../model/mesh.js';
import { buildPrompt } from './prompt.js';
import { buildCaxaGuide } from './caxaGuide.js';

export function writeReading(analysis, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'reading.json');
  fs.writeFileSync(jsonPath, JSON.stringify(serializeReading(analysis), null, 2));
  const pngPath = path.join(outDir, 'reading.png');
  writePNG(pngPath, renderReadingImage(analysis));
  return { json: jsonPath, png: pngPath };
}

// 建模交付物
export function writeBuild({ spec, vox, mesh, isoCanvas, meta }, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const recipe = buildRecipe(spec);
  const modelJson = {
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
    recipe,
    source: meta.source,
    diagnostics: meta.diagnostics,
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
  fs.writeFileSync(caxaPath, buildCaxaGuide(spec, modelJson, recipe));
  return { json: modelPath, obj: objPath, axonometric: axoPath, prompt: promptPath, caxaGuide: caxaPath };
}

function fmt(v) {
  return typeof v === 'number' ? (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1)) : JSON.stringify(v);
}

export function buildRecipe(spec) {
  const steps = [];
  if (spec.z.baseTop > 0) {
    steps.push({
      op: 'extrude_profile',
      desc: spec.baseProfile === 'rect'
        ? `底板：矩形按视图框范围拉伸 Z 0~${fmt(spec.z.baseTop)}`
        : `底板：按俯视图剪影（含槽/缺口）拉伸 Z 0~${fmt(spec.z.baseTop)}`,
    });
  }
  for (const f of spec.features) {
    let desc = f.label || '';
    if (f.type === 'boss' || f.type === 'bore') {
      const verb = f.type === 'boss' ? '加' : '减';
      if (f.axis === 'X' || f.axis === 'Y') {
        desc = desc || `${verb}水平圆柱 Ø${fmt(Number(f.d))}，沿 ${f.axis} 向，轴线过 ${JSON.stringify(f.axisLine)}`;
      } else {
        desc = desc || `${verb} Z 向圆柱 Ø${fmt(Number(f.d))}，圆心 (${(f.at || []).join(',')})，Z ${fmt(f.z?.[0])}~${fmt(f.z?.[1])}`;
      }
    } else if (f.type === 'add_box' || f.type === 'cut_box') {
      desc = desc || `${f.type === 'add_box' ? '加' : '减'}长方体 X ${f.x} Y ${f.y} Z ${f.z}`;
    } else if (f.type === 'add_prism' || f.type === 'cut_prism') {
      const ax = f.axis || 'X';
      const range = f.range || (ax === 'X' ? f.x : ax === 'Y' ? f.y : f.z);
      desc = desc || `${f.type === 'add_prism' ? '加' : '减'}多边形沿 ${ax} 向拉伸 ${range}（${(f.points || []).length} 点）`;
    } else if (f.type === 'cut_slot') {
      desc = desc || `切 U 型槽：宽 ${fmt(Number(f.width))} 深 ${fmt(Number(f.depth))}（${f.axis} ${f.side} 侧切入）`;
    } else if (f.type === 'add_arch') {
      desc = desc || `加带半圆顶立板 R${fmt(Number(f.r ?? (f.x[1] - f.x[0]) / 2))}`;
    }
    steps.push({ op: f.type, desc, params: f });
  }
  return steps;
}
