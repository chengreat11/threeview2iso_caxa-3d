// 离线单元测试：不连接 CAXA，只验证坐标翻译 / 轮廓提取 / PNG 编码。
import assert from 'node:assert/strict';
import { translateFeature, baseDescriptor, mapPoint, UnsupportedFeatureError } from '../src/recipe.js';
import { outlineFromMask, rectLoop } from '../src/outline.js';
import { bmpToPng } from '../lib/png.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('PASS  ' + name);
  } catch (e) {
    console.error('FAIL  ' + name + '\n  ' + e.message);
    process.exitCode = 1;
  }
}

const ctx = { X: 100, Y: 100, Z: 60 };

test('坐标换算：y_top 向下 → 模型 Y 向上', () => {
  assert.deepEqual(mapPoint(10, 20, 100), [10, 80]);
});

test('boss Z 向圆柱 → cylinder/unite', () => {
  const d = translateFeature({ type: 'boss', at: [10, 20], d: 10, z: [5, 15] }, ctx);
  assert.equal(d.kind, 'cylinder');
  assert.equal(d.r, 5);
  assert.equal(d.h, 10);
  assert.deepEqual(d.pt, [10, 80, 5]);
  assert.deepEqual(d.vec, [0, 0, 1]);
  assert.equal(d.mode, 'unite');
});

test('bore X 向圆柱 → cylinder/subtract', () => {
  const d = translateFeature({ type: 'bore', axis: 'X', axisLine: { y: 20, z: 30 }, d: 8, x: [10, 50] }, ctx);
  assert.equal(d.kind, 'cylinder');
  assert.equal(d.r, 4);
  assert.equal(d.h, 40);
  assert.deepEqual(d.pt, [10, 80, 30]);
  assert.deepEqual(d.vec, [1, 0, 0]);
  assert.equal(d.mode, 'subtract');
});

test('bore Y 向圆柱 → cylinder/subtract', () => {
  const d = translateFeature({ type: 'bore', axis: 'Y', axisLine: { x: 30, z: 25 }, d: 10, y: [10, 40] }, ctx);
  assert.equal(d.kind, 'cylinder');
  assert.deepEqual(d.vec, [0, 1, 0]);
  // y_top 10..40 → 模型 Y 60..90，起点取 60
  assert.deepEqual(d.pt, [30, 60, 25]);
  assert.equal(d.h, 30);
});

test('cut_box 坐标映射', () => {
  const d = translateFeature({ type: 'cut_box', x: [10, 20], y: [10, 30], z: [0, 5] }, ctx);
  assert.equal(d.kind, 'block');
  assert.equal(d.y0, 70);
  assert.equal(d.y1, 90);
  assert.equal(d.z0, 0);
  assert.equal(d.z1, 5);
  assert.equal(d.mode, 'subtract');
});

test('add_prism axis=Z → prism，z 区间保留', () => {
  const d = translateFeature({
    type: 'add_prism', axis: 'Z', z: [48, 100],
    points: [[0, 0], [10, 0], [10, 10], [0, 10]],
  }, ctx);
  assert.equal(d.kind, 'prism');
  assert.equal(d.z0, 48);
  assert.equal(d.z1, 100);
  assert.deepEqual(d.loops[0][0], [0, 100]);
  assert.deepEqual(d.loops[0][2], [10, 90]);
});

test('add_prism axis=X 明确报 UnsupportedFeatureError', () => {
  assert.throws(
    () => translateFeature({ type: 'add_prism', axis: 'X', range: [0, 8], points: [[0, 0], [1, 0], [1, 1]] }, ctx),
    UnsupportedFeatureError,
  );
});

test('cut_slot 生成闭合 U 槽轮廓并沿 Z 切除', () => {
  const d = translateFeature({
    type: 'cut_slot', axis: 'X', side: 'min', width: 20, depth: 30, center: 50, z: [0, 10],
  }, ctx);
  assert.equal(d.kind, 'prism');
  assert.equal(d.mode, 'subtract');
  assert.equal(d.z0, 0);
  assert.equal(d.z1, 10);
  assert.ok(d.loops[0].length > 4);
  for (const [x, y] of d.loops[0]) {
    assert.ok(x <= 101 && y >= -1 && y <= 101, `point out of range: ${x},${y}`);
  }
});

test('baseDescriptor rect / silhouette 校验', () => {
  const rect = baseDescriptor({ baseProfile: 'rect', z: { baseTop: 7 } }, { X: 60, Y: 40, Z: 20 });
  assert.equal(rect.kind, 'prism');
  assert.equal(rect.z1, 7);
  assert.deepEqual(rectLoop({ X: 60, Y: 40 })[0], [[0, 0], [60, 0], [60, 40], [0, 40]]);
  assert.throws(() => baseDescriptor({ baseProfile: 'silhouette', z: { baseTop: 5 } }, { X: 10, Y: 10 }), /baseContours/);
  const sil = baseDescriptor({ baseProfile: 'silhouette', z: { baseTop: 5 } }, { X: 10, Y: 10 }, rectLoop({ X: 10, Y: 10 }));
  assert.equal(sil.loops.length, 1);
});

test('剪影掩膜 → 闭合轮廓（矩形）', () => {
  const w = 10, h = 5;
  const data = new Uint8Array(w * h).fill(1);
  const loops = outlineFromMask({ w, h, data }, { X: 20, Y: 10 }, { epsilonPx: 0.2 });
  assert.equal(loops.length, 1);
  assert.equal(loops[0].length, 4);
  const xs = loops[0].map((p) => p[0]);
  const ys = loops[0].map((p) => p[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [0, 20]);
  assert.deepEqual([Math.min(...ys), Math.max(...ys)], [0, 10]);
});

test('BMP → PNG 转换', () => {
  // 最小 1x1 24-bit BMP（bottom-up）
  const bmp = Buffer.alloc(54 + 4);
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(58, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18);
  bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(0, 30);
  bmp[54] = 255; bmp[55] = 0; bmp[56] = 0; // BGR = red
  const { png, width, height } = bmpToPng(bmp);
  assert.equal(width, 1);
  assert.equal(height, 1);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

console.log(`\n${passed} tests passed`);
