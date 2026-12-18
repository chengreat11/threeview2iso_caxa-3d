// IR / planner / 后端能力预检测试（不启动 CAXA）。
import assert from 'node:assert/strict';
import { planFromSpec, specFeatureToIR } from '../src/model/planner.js';
import { normalizeSpec } from '../src/model/spec.js';
import { preflightIR, validateIR, IR_VERSION } from '../src/model/ir.js';
import { voxelCapabilities, voxelizeIR } from '../src/model/voxel.js';
import { caxaCapabilities } from '../src/adapters/caxa/capabilities.js';
import { translateIRFeature, translateFeature, UnsupportedFeatureError } from '../src/adapters/caxa/recipe.js';
import { readDrawing, serializeReading } from '../src/reading/index.js';
import { expandProfile } from '../src/model/profile.js';

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`);
  }
}

const dims = { X: 100, Y: 100, Z: 60 };
const ctx = { dims, spec: { z: { baseTop: 0, total: 60 } }, baseTop: 0 };

console.log('\n[planner: spec → IR 唯一坐标换算]');
test('box：y_top 向下 → 模型 Y 向后', () => {
  const f = specFeatureToIR({ type: 'cut_box', x: [10, 20], y: [10, 30], z: [0, 5] }, ctx);
  assert.equal(f.op, 'cut');
  assert.deepEqual(f.shape, { type: 'box', min: [10, 70, 0], max: [20, 90, 5] });
});

test('boss Z 向圆柱 → cylinder p0/p1', () => {
  const f = specFeatureToIR({ type: 'boss', at: [10, 20], d: 10, z: [5, 15] }, ctx);
  assert.equal(f.op, 'add');
  assert.deepEqual(f.shape, { type: 'cylinder', p0: [10, 80, 5], p1: [10, 80, 15], r: 5 });
});

test('bore X 向圆柱 → cylinder p0/p1', () => {
  const f = specFeatureToIR({ type: 'bore', axis: 'X', axisLine: { y: 20, z: 30 }, d: 8, x: [10, 50] }, ctx);
  assert.equal(f.op, 'cut');
  assert.deepEqual(f.shape, { type: 'cylinder', p0: [10, 80, 30], p1: [50, 80, 30], r: 4 });
});

test('bore Y 向圆柱：俯视 y 区间翻转成模型 Y 区间', () => {
  const f = specFeatureToIR({ type: 'bore', axis: 'Y', axisLine: { x: 30, z: 25 }, d: 10, y: [10, 40] }, ctx);
  assert.deepEqual(f.shape, { type: 'cylinder', p0: [30, 60, 25], p1: [30, 90, 25], r: 5 });
});

test('add_prism Z：profile 的 y 翻转，z 区间保留', () => {
  const f = specFeatureToIR({
    type: 'add_prism', axis: 'Z', z: [48, 100],
    points: [[0, 0], [10, 0], [10, 10], [0, 10]],
  }, { ...ctx, dims: { X: 100, Y: 100, Z: 100 } });
  assert.equal(f.shape.axis, 'Z');
  assert.deepEqual(f.shape.range, [48, 100]);
  assert.deepEqual(f.shape.profile[0], [0, 100]);
  assert.deepEqual(f.shape.profile[2], [10, 90]);
});

test('add_prism X：profile 为 [y_model, z]，range 为 x', () => {
  const f = specFeatureToIR({
    type: 'add_prism', axis: 'X', range: [0, 8],
    points: [[0, 0], [10, 0], [10, 20]],
  }, ctx);
  assert.deepEqual(f.shape, {
    type: 'prism', axis: 'X',
    profile: [[100, 0], [90, 0], [90, 20]], range: [0, 8],
  });
});

test('planFromSpec 生成完整 IR 且版本正确', () => {
  const spec = normalizeSpec({
    name: 't', z: { total: 60, baseTop: 10 }, baseProfile: 'rect',
    features: [{ type: 'add_box', x: [0, 10], y: [0, 10], z: [0, 10] }],
  });
  const { ir } = planFromSpec(spec, { dims });
  assert.equal(ir.irVersion, IR_VERSION);
  assert.equal(ir.base.profile, 'rect');
  assert.equal(ir.features[0].id, 'f1');
  validateIR(ir);
});

test('斜面 F 的两种表达：X 向 prism 不支持，box+圆柱替代可预检通过', () => {
  const bad = normalizeSpec({
    z: { total: 100, baseTop: 50 }, baseProfile: 'rect',
    features: [{
      type: 'add_prism', axis: 'X', range: [100, 150],
      points: [[0, 50], [45, 100], [45, 50]],
    }],
  });
  const good = normalizeSpec({
    z: { total: 100, baseTop: 50 }, baseProfile: 'rect',
    features: [
      { type: 'add_box', x: [100, 150], y: [0, 45], z: [50, 100] },
      { type: 'bore', axis: 'X', axisLine: { y: 22.5, z: 75 }, d: 10000, x: [100, 151] },
    ],
  });
  const d = { X: 150, Y: 75, Z: 100 };
  const badIR = planFromSpec(bad, { dims: d }).ir;
  const goodIR = planFromSpec(good, { dims: d }).ir;
  const pb = preflightIR(badIR, caxaCapabilities);
  const pg = preflightIR(goodIR, caxaCapabilities);
  assert.equal(pb.ok, false);
  assert.equal(pb.unsupported[0].shape, 'prism');
  assert.ok(pb.unsupported[0].alternatives.some((s) => s.includes('圆柱')));
  assert.equal(pg.ok, true);
  assert.equal(preflightIR(badIR, voxelCapabilities).ok, true);
});

console.log('\n[IR → CAXA 描述符]');
test('box → block（坐标不再换算）', () => {
  const d = translateIRFeature({ id: 'f1', op: 'cut', shape: { type: 'box', min: [10, 70, 0], max: [20, 90, 5] } });
  assert.equal(d.kind, 'block');
  assert.equal(d.y0, 70);
  assert.equal(d.y1, 90);
  assert.equal(d.mode, 'subtract');
});

test('IR cylinder → cylinder（低端为起点，方向取正轴）', () => {
  const d = translateIRFeature({ id: 'f1', op: 'add', shape: { type: 'cylinder', p0: [10, 80, 5], p1: [10, 80, 15], r: 5 } });
  assert.equal(d.kind, 'cylinder');
  assert.equal(d.h, 10);
  assert.deepEqual(d.pt, [10, 80, 5]);
  assert.deepEqual(d.vec, [0, 0, 1]);
  assert.equal(d.mode, 'unite');
});

test('IR prism X → UnsupportedFeatureError', () => {
  assert.throws(
    () => translateIRFeature({ id: 'f1', op: 'add', shape: { type: 'prism', axis: 'X', profile: [[0, 0], [1, 0], [1, 1]], range: [0, 8] } }),
    UnsupportedFeatureError,
  );
});

test('旧 translateFeature 接口保持兼容（经 planner 换算）', () => {
  const d = translateFeature({ type: 'boss', at: [10, 20], d: 10, z: [5, 15] }, { X: 100, Y: 100, Z: 60 });
  assert.equal(d.kind, 'cylinder');
  assert.deepEqual(d.pt, [10, 80, 5]);
});

console.log('\n[体素后端：直接消费 IR]');
test('voxelizeIR 用 IR 建 10×10×10 立方体', () => {
  const spec = normalizeSpec({ z: { total: 10, baseTop: 0 }, baseProfile: 'rect', features: [{ type: 'add_box', x: [0, 10], y: [0, 10], z: [0, 10] }] });
  const { ir } = planFromSpec(spec, { dims: { X: 10, Y: 10, Z: 10 } });
  const vox = voxelizeIR(ir, { res: 10 });
  assert.ok(Math.abs(vox.volume - 1000) < 1e-6, `volume=${vox.volume}`);
});

test('validateIR 拒绝未知形状', () => {
  assert.throws(() => validateIR({ irVersion: IR_VERSION, features: [{ id: 'f1', op: 'add', shape: { type: 'cone' } }] }), /未知形状|未定义/);
});

test('cut_slot 生成真实圆弧轮廓：IR 保留 arc，离散只发生在后端', () => {
  const f = specFeatureToIR({ type: 'cut_slot', axis: 'X', side: 'min', width: 20, depth: 30, center: 50, z: [0, 10] }, ctx);
  const arcs = f.shape.profile.filter((el) => el && !Array.isArray(el) && el.arc);
  assert.equal(arcs.length, 1);
  // 俯视 y 翻成模型 Y 后圆弧扫掠方向翻转，但角度跨度仍是 180°
  assert.ok(Math.abs(Math.abs(arcs[0].arc[4] - arcs[0].arc[3]) - 180) < 1e-9);
  const pts = expandProfile(f.shape.profile);
  assert.ok(pts.length > 12, `离散点数 ${pts.length}`);
  assert.ok(pts.every(Array.isArray));
  // CAXA 翻译仍然得到点列（CreateArc 会卡死）
  const d = translateIRFeature({ id: 'f1', op: 'cut', shape: f.shape });
  assert.equal(d.kind, 'prism');
  assert.ok(d.loops[0].every(Array.isArray));
  assert.ok(d.loops[0].length > 12);
});

test('add_arch 生成真实圆弧轮廓', () => {
  const f = specFeatureToIR({
    type: 'add_arch', x: [0, 40], y: [0, 10], zBottom: 0, zSpring: 20, r: 20, zTop: 40,
  }, { ...ctx, spec: { z: { baseTop: 0, total: 60 } }, baseTop: 0 });
  assert.equal(f.shape.axis, 'Y');
  assert.equal(f.shape.profile.filter((el) => el && !Array.isArray(el) && el.arc).length, 1);
});

console.log('\n[读图公共对象与内部数据分离]');
test('readDrawing 不暴露 _sheet/_lineWidth，视图不带墨迹掩膜，序列化带 schemaVersion', () => {
  const an = readDrawing('fixtures/rocker-arm.jpg', {});
  assert.equal(an._sheet, undefined);
  assert.equal(an._lineWidth, undefined);
  assert.equal(an.views.top.ink, undefined);
  assert.equal(an.views.top.thin, undefined);
  assert.ok(an.views.top.silhouette, '俯视剪影应保留（建模需要）');
  const json = serializeReading(an);
  assert.equal(typeof json.schemaVersion, 'number');
  assert.equal(json.views.top.ink, undefined);
});

console.log(`\nIR 测试：通过 ${passed}，失败 ${failed}`);
if (failed) process.exit(1);
