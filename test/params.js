// 参数化 spec 测试：表达式求值 / 参数依赖 / spec 数值字段解析 / 报错。
import assert from 'node:assert/strict';
import { evaluateExpression, resolveParams, resolveSpecParameters, ParamError } from '../src/model/params.js';
import { normalizeSpec } from '../src/model/spec.js';
import { planFromSpec } from '../src/model/planner.js';
import { voxelizeIR } from '../src/model/voxel.js';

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

console.log('\n[params: 表达式]');
test('四则运算、括号、幂（右结合）、一元负号', () => {
  const ev = (s) => evaluateExpression(s, () => undefined);
  assert.equal(ev('2 + 3 * 4'), 14);
  assert.equal(ev('(2 + 3) * 4'), 20);
  assert.equal(ev('2 ^ 3 ^ 2'), 512);
  assert.equal(ev('-2 ^ 2'), -4);
  assert.equal(ev('10 % 3'), 1);
});

test('函数与常量', () => {
  const ev = (s) => evaluateExpression(s, () => undefined);
  assert.equal(ev('sqrt(16) + min(3, 5)'), 7);
  assert.equal(ev('round(max(1.2, 2.6))'), 3);
  assert.ok(Math.abs(ev('sin(pi / 2)') - 1) < 1e-12);
  assert.ok(Math.abs(ev('cos(0) + atan2(1, 1) - pi / 4') - 1) < 1e-12);
});

test('表达式错误：未知参数 / 语法错误 / 除零', () => {
  assert.throws(() => evaluateExpression('L + 1', () => undefined), /未知参数/);
  assert.throws(() => evaluateExpression('2 + * 3', () => undefined), ParamError);
  assert.throws(() => evaluateExpression('1 / 0', () => undefined), /除以零/);
  assert.throws(() => evaluateExpression('foo(1)', () => undefined), /未知函数/);
});

console.log('\n[params: 参数依赖]');
test('参数之间可以互相引用', () => {
  const p = resolveParams({ L: 150, wall: 18, xEnd: 'L - wall', half: 'L / 2', d: 'min(wall, 10)' });
  assert.deepEqual(p, { L: 150, wall: 18, xEnd: 132, half: 75, d: 10 });
});

test('循环依赖与未知依赖报错', () => {
  assert.throws(() => resolveParams({ a: 'b + 1', b: 'a + 1' }), /循环依赖/);
  assert.throws(() => resolveParams({ a: 'missing + 1' }), /未知参数/);
});

console.log('\n[params: spec 集成]');
test('normalizeSpec 解析 z / features 数值字段，保留 label', () => {
  const raw = {
    name: '参数化测试',
    units: 'mm',
    note: '说明 L=150 原样保留',
    params: { L: 150, W: 75, H: 100, wall: 18, holeD: 8, xEnd: 'L - wall' },
    z: { total: 'H', baseTop: 'H / 2' },
    baseProfile: 'rect',
    features: [
      { type: 'add_box', x: [0, 'L'], y: [0, 'W'], z: ['H / 2', 'H'], label: 'L=150 的块' },
      { type: 'bore', axis: 'X', axisLine: { y: 'W / 2', z: 'H / 2 + 10' }, d: 'holeD', x: ['xEnd', 'L'], label: '孔' },
      {
        type: 'add_prism', axis: 'Z', z: [0, 'H'],
        points: [[0, 0], ['L', 0], ['L', 'W'], [0, 'W']],
        label: 'Z 向板',
      },
    ],
  };
  const spec = normalizeSpec(raw);
  assert.deepEqual(spec.z, { baseTop: 50, total: 100 });
  assert.equal(spec.features[0].x[1], 150);
  assert.equal(spec.features[0].z[0], 50);
  assert.equal(spec.features[0].label, 'L=150 的块');
  assert.equal(spec.features[1].axisLine.y, 37.5);
  assert.equal(spec.features[1].axisLine.z, 60);
  assert.equal(spec.features[1].x[0], 132);
  assert.deepEqual(spec.features[2].points[2], [150, 75]);
  assert.equal(spec.name, '参数化测试');
  assert.equal(spec.note, '说明 L=150 原样保留');
  assert.deepEqual(spec.params, { L: 150, W: 75, H: 100, wall: 18, holeD: 8, xEnd: 132 });
  // 走完 IR 与体素后端
  const { ir } = planFromSpec(spec, { dims: { X: 150, Y: 75, Z: 100 } });
  assert.equal(ir.features.length, 3);
  const vox = voxelizeIR(ir, { res: 40 });
  assert.ok(vox.volume > 0);
});

test('未知参数/循环依赖在 normalizeSpec 中抛出', () => {
  assert.throws(
    () => normalizeSpec({ z: { total: 10 }, params: { a: 'b' }, features: [{ type: 'add_box', x: [0, 'a'], y: [0, 1], z: [0, 1] }] }),
    /未知参数/,
  );
  assert.throws(
    () => normalizeSpec({ z: { total: 10 }, params: { a: 'b + 1', b: 'a + 1' }, features: [] }),
    /循环依赖/,
  );
});

test('resolveSpecParameters 不解析 label/units/name', () => {
  const { spec } = resolveSpecParameters({
    name: 'mm', units: 'mm', note: 'H',
    params: { H: 10 },
    z: { total: 'H' },
    features: [{ type: 'add_box', x: [0, 'H'], y: [0, 'H'], z: [0, 'H'], label: 'H' }],
  });
  assert.equal(spec.name, 'mm');
  assert.equal(spec.units, 'mm');
  assert.equal(spec.note, 'H');
  assert.equal(spec.features[0].label, 'H');
  assert.equal(spec.z.total, 10);
  assert.equal(spec.features[0].x[1], 10);
});

console.log(`\n参数化测试：通过 ${passed}，失败 ${failed}`);
if (failed) process.exit(1);
