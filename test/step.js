// OCCT 精确后端 / STEP 导出测试（会加载 WASM，耗时数秒；不启动 CAXA）。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { normalizeSpec } from '../src/model/spec.js';
import { planFromSpec } from '../src/model/planner.js';
import { preflightIR, IR_VERSION } from '../src/model/ir.js';
import { exportStepFromIR, occtCapabilities, measureStepFile } from '../src/backends/occt.js';
import { caxaCapabilities } from '../src/adapters/caxa/capabilities.js';

const root = process.cwd();
const outDir = path.join(root, 'out', '_test_step');
fs.mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`);
  }
}

function near(a, b, tol = 1e-6) {
  return Math.abs(a - b) <= tol;
}

console.log('\n[OCCT / STEP]');
const irFile = path.join(outDir, 'x-prism.step');
let result;
await test('X 向三角棱柱 + box + Y 向孔 → 导出 STEP 并回读校验', async () => {
  const spec = normalizeSpec({
    name: 'x-prism-step',
    baseProfile: 'rect',
    z: { baseTop: 0, total: 30 },
    features: [
      // 沿 X 拉伸的三角棱柱：YZ 截面 (Y 0..20, Z 0..10)
      { type: 'add_prism', axis: 'X', range: [0, 50], points: [[0, 0], [20, 0], [20, 10]], label: 'X 向三角棱柱' },
      { type: 'add_box', x: [0, 50], y: [0, 10], z: [0, 30], label: '立板' },
      { type: 'bore', axis: 'Y', axisLine: { x: 25, z: 15 }, d: 10, y: [0, 20], label: 'Y 向孔' },
    ],
  });
  const { ir } = planFromSpec(spec, { dims: { X: 50, Y: 20, Z: 30 } });
  // CAXA 仍不支持 X 向 prism，OCCT 必须支持
  assert.equal(preflightIR(ir, caxaCapabilities).ok, false);
  assert.equal(preflightIR(ir, occtCapabilities).ok, true);
  result = await exportStepFromIR(ir, irFile);
  assert.ok(fs.existsSync(irFile));
  assert.ok(result.bytes > 1000, `bytes=${result.bytes}`);
  const head = fs.readFileSync(irFile, 'utf8').slice(0, 40);
  assert.ok(head.includes('ISO-10303-21'), 'STEP 头必须存在');
  assert.equal(result.format, 'STEP AP214');
  assert.equal(result.verify.pass, true, `偏差 ${result.verify.worstCornerDeviation}`);
  assert.ok(near(result.bbox.min[0], 0) && near(result.bbox.min[1], 0) && near(result.bbox.min[2], 0));
  assert.ok(near(result.bbox.max[0], 50) && near(result.bbox.max[1], 20) && near(result.bbox.max[2], 30));
  // 独立读回 STEP 再测一次包围盒
  const got = await measureStepFile(irFile);
  assert.ok(near(got.size[0], 50) && near(got.size[1], 20) && near(got.size[2], 30));
});

await test('剪影底板（含内孔环）→ STEP', async () => {
  const outer = [[0, 0], [100, 0], [100, 50], [0, 50]];
  const inner = [[40, 10], [60, 10], [60, 40], [40, 40]];
  const ir = {
    irVersion: IR_VERSION,
    name: 'silhouette-hole',
    units: 'mm',
    dims: { X: 100, Y: 50, Z: 10 },
    base: { profile: 'silhouette', height: 10, contours: [outer, inner] },
    features: [],
  };
  const r = await exportStepFromIR(ir, path.join(outDir, 'silhouette.step'));
  assert.equal(r.verify.pass, true, `偏差 ${r.verify.worstCornerDeviation}`);
  assert.ok(near(r.bbox.size[0], 100) && near(r.bbox.size[1], 50) && near(r.bbox.size[2], 10));
});

await test('cut_slot 真实圆弧 → STEP 含圆柱面（不再是折线棱面）', async () => {
  const spec = normalizeSpec({
    name: 'slot-arc',
    baseProfile: 'rect',
    z: { baseTop: 10, total: 20 },
    features: [
      { type: 'cut_slot', axis: 'X', side: 'min', width: 20, depth: 30, center: 30, z: [0, 10], label: 'U 型槽' },
    ],
  });
  const { ir } = planFromSpec(spec, { dims: { X: 100, Y: 60, Z: 20 } });
  const arcCount = ir.features[0].shape.profile.filter((el) => el && !Array.isArray(el)).length;
  assert.equal(arcCount, 1, 'IR 应保留 1 段圆弧');
  const file = path.join(outDir, 'slot.step');
  const r = await exportStepFromIR(ir, file);
  assert.equal(r.verify.pass, true, `偏差 ${r.verify.worstCornerDeviation}`);
  assert.ok(near(r.bbox.size[0], 100) && near(r.bbox.size[1], 60) && near(r.bbox.size[2], 10));
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('CYLINDRICAL_SURFACE'), 'STEP 应包含真实圆柱面');
});

await test('add_arch 半圆顶 → STEP 含圆柱面', async () => {
  const spec = normalizeSpec({
    name: 'arch-arc',
    baseProfile: 'rect',
    z: { baseTop: 0, total: 40 },
    features: [
      { type: 'add_arch', x: [0, 40], y: [0, 10], zBottom: 0, zSpring: 20, r: 20, zTop: 40, label: '拱板' },
    ],
  });
  const { ir } = planFromSpec(spec, { dims: { X: 40, Y: 10, Z: 40 } });
  const file = path.join(outDir, 'arch.step');
  const r = await exportStepFromIR(ir, file);
  assert.equal(r.verify.pass, true, `偏差 ${r.verify.worstCornerDeviation}`);
  assert.ok(near(r.bbox.size[0], 40) && near(r.bbox.size[1], 10) && near(r.bbox.size[2], 40));
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('CYLINDRICAL_SURFACE'), 'STEP 应包含真实圆柱面');
});

try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }

console.log(`\nSTEP 测试：通过 ${passed}，失败 ${failed}`);
if (failed) process.exit(1);
