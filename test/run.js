// 回归测试：node test/run.js（零依赖，自带断言）
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createMask, dilate, erode, open, close, fillEnclosed, label, bbox, maskCount } from '../src/core/mask.js';
import { splitByStrokeWidth } from '../src/reading/lines.js';
import { classifySection } from '../src/reading/section.js';
import { detectBrokenLines } from '../src/reading/brokenLines.js';
import { readDrawing } from '../src/reading/index.js';
import { buildFromSpec } from '../src/build.js';
import { normalizeSpec } from '../src/model/spec.js';
import { voxelize } from '../src/model/voxel.js';
import { voxelToMesh } from '../src/model/mesh.js';

const root = process.cwd();
const results = [];
function test(name, fn) {
  const t0 = Date.now();
  try {
    fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    results.push({ name, ok: false, err: e });
    console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`);
  }
}

function drawRect(m, x0, y0, x1, y1, v = 1) {
  for (let x = x0; x <= x1; x++) { m.data[y0 * m.w + x] = v; m.data[y1 * m.w + x] = v; }
  for (let y = y0; y <= y1; y++) { m.data[y * m.w + x0] = v; m.data[y * m.w + x1] = v; }
}

console.log('\n[core/mask]');
test('膨胀/腐蚀会改变面积，开闭运算幂等', () => {
  const m = createMask(21, 21);
  m.data[10 * 21 + 10] = 1;
  assert.equal(maskCount(dilate(m, 1)), 9);
  assert.equal(maskCount(erode(dilate(m, 1), 1)), 1);
  const r = createMask(40, 30);
  drawRect(r, 5, 5, 34, 24);
  assert.equal(maskCount(close(open(r, 2), 2)), maskCount(close(open(r, 2), 2)));
});
test('fillEnclosed 填充闭合环内部、不填外部', () => {
  const m = createMask(30, 30);
  drawRect(m, 5, 5, 24, 24, 1);
  const f = fillEnclosed(m);
  assert.equal(f.data[15 * 30 + 15], 1, '内部应被填实');
  assert.equal(f.data[2 * 30 + 2], 0, '外部不应被填');
  assert.ok(maskCount(f) > maskCount(m) * 2);
});
test('label 统计连通域数量与包围盒', () => {
  const m = createMask(40, 20);
  m.data[5 * 40 + 5] = 1; m.data[5 * 40 + 6] = 1; m.data[15 * 40 + 30] = 1;
  const lab = label(m, 8);
  assert.equal(lab.n, 2);
  assert.equal(lab.stats[0].area, 2);
  assert.deepEqual(bbox(m), { x0: 5, y0: 5, x1: 30, y1: 15, w: 26, h: 11 });
});

console.log('\n[reading/lines 国标线宽分离]');
test('粗4px框 + 细1px线 → 双峰，粗线占比合理', () => {
  const m = createMask(60, 60);
  drawRect(m, 10, 10, 49, 49, 1);
  // 把框加粗到 3px
  const ring = createMask(60, 60);
  drawRect(ring, 10, 10, 49, 49, 1);
  const thickRing = dilate(ring, 1);
  for (let i = 0; i < m.data.length; i++) m.data[i] = thickRing.data[i];
  for (let x = 5; x < 55; x++) m.data[5 * 60 + x] = 1; // 细线
  const sw = splitByStrokeWidth(m, {});
  assert.equal(sw.bimodal, true);
  assert.ok(sw.thickRatio > 0.3 && sw.thickRatio < 0.95);
  assert.equal(sw.thick.data[5 * 60 + 30], 0, '细线不应进粗实线');
  assert.equal(sw.thick.data[10 * 60 + 30], 1, '粗框应进粗实线');
});
test('全 1px 单峰图 → 安全退回（thick=全墨迹，thin 空）', () => {
  const m = createMask(40, 40);
  drawRect(m, 8, 8, 31, 31, 1);
  const sw = splitByStrokeWidth(m, {});
  assert.equal(sw.bimodal, false);
  assert.equal(maskCount(sw.thin), 0);
  assert.equal(maskCount(sw.thick), maskCount(m));
});

console.log('\n[reading/section 剖视检测]');
function makeHatchView(w, h, spacing = 10) {
  const ink = createMask(w, h);
  // 45° 平行剖面线（细线）
  for (let c = -h; c < w; c += spacing) {
    for (let y = 0; y < h; y++) {
      const x = c + y;
      if (x >= 0 && x < w) ink.data[y * w + x] = 1;
    }
  }
  const thin = createMask(w, h);
  for (let i = 0; i < ink.data.length; i++) thin.data[i] = ink.data[i];
  return { ink, thin, thinPixels: maskCount(thin), lineWidth: { bimodal: true } };
}
test('等距 45° 剖面线 → 全剖视', () => {
  const v = makeHatchView(120, 120, 10);
  const r = classifySection(v);
  assert.equal(r.type, 'full');
  assert.ok(r.lines >= 4 && r.asym > 0.3);
});
test('只有圆（无剖面线）→ 不误判', () => {
  const w = 120; const h = 120;
  const ink = createMask(w, h);
  for (let a = 0; a < 360; a += 2) {
    const rad = (a * Math.PI) / 180;
    for (const r of [30, 42]) {
      const x = Math.round(60 + r * Math.cos(rad));
      const y = Math.round(60 + r * Math.sin(rad));
      ink.data[y * w + x] = 1;
    }
  }
  const thin = createMask(w, h);
  for (let i = 0; i < ink.data.length; i++) thin.data[i] = ink.data[i];
  const r = classifySection({ ink, thin, thinPixels: maskCount(thin), lineWidth: { bimodal: true } });
  assert.equal(r.type, 'none');
});


test('虚线/点画线检测：等距短划锁定，实线不误判', () => {
  const m = createMask(120, 40);
  // 点画线：10px 画 + 4px 缺，横向 y=10
  for (let x = 4; x < 116; x += 13) for (let k = 0; k < 10 && x + k < 116; k++) m.data[10 * 120 + x + k] = 1;
  // 实线：y=25 连续
  for (let x = 4; x < 116; x++) m.data[25 * 120 + x] = 1;
  const b = detectBrokenLines(m, {});
  assert.ok(b.chains.length >= 1, '应检出点画线');
  assert.equal(b.mask.data[10 * 120 + 20], 1, '点画线应被标记');
  assert.equal(b.mask.data[25 * 120 + 60], 0, '连续实线不应被标记');
});
console.log('\n[reading 读图 · fixtures]');
let rocker;
let bearing;
test('摇臂：主+俯配对、A-A 块进 extras、无剖视误判、同心圆 4 个', () => {
  rocker = readDrawing(path.join(root, 'fixtures/rocker-arm.jpg'), {});
  assert.equal(rocker.layout.kind, 'pair');
  assert.equal(rocker.layout.threeViewReady, false);
  assert.equal(rocker.views.front.bbox.w, 473);
  assert.equal(rocker.views.top.bbox.w, 472);
  assert.equal(rocker.extras.length, 1);
  assert.equal(rocker.extras[0].bbox.w, 397);
  assert.equal(rocker.sections.any, false, '无剖面线不应判剖视');
  const ds = rocker.views.top.circles.map((c) => Math.round(c.dPx)).sort((a, b) => a - b);
  assert.deepEqual(ds, [66, 80, 118, 174]);
  assert.equal(rocker.lineWidth.bimodal, true);
  assert.ok(rocker.brokenLines.chains > 0, '应检出中心线/虚线');
});
test('轴承支座：三视图配对成功、无剖视、标定比例', () => {
  bearing = readDrawing(path.join(root, 'fixtures/bearing-support.jpg'), { len: 'top.w=62' });
  assert.equal(bearing.layout.kind, 'triple');
  assert.equal(bearing.layout.threeViewReady, true);
  assert.ok(bearing.views.front && bearing.views.top && bearing.views.side);
  assert.equal(bearing.sections.any, false);
  assert.ok(bearing.scale.scaleKnown);
  assert.ok(Math.abs(bearing.scale.mmPerPx - 62 / bearing.views.top.bbox.w) < 1e-9);
  const ds = bearing.views.top.circles.map((c) => Math.round(c.dPx));
  assert.ok(ds.some((d) => Math.abs(d - 104) <= 2), `应检出 Ø26(≈104px) 圆柱，实际 ${ds}`);
  assert.ok(ds.some((d) => Math.abs(d - 38) <= 2), `应检出 Ø10(≈38px) 孔，实际 ${ds}`);
  assert.equal(bearing.annotations.straightLong > 0, true);
  assert.ok(bearing.brokenLines.chains > 0);
  const bds = bearing.views.top.circles.map((c) => Math.round(c.dPx));
  assert.deepEqual(bds.slice().sort((a, b) => a - b), [30, 30, 30, 30, 38, 104], '俯视图应只有 4×Ø8、Ø10、Ø26，不应有虚线假圆');
  assert.ok(bearing.brokenLines.centerlineChains > 0, '应识别出轴线/对称线');
  assert.ok(bearing.brokenLines.protectedRingPixels > 0, '圆环结构线应受保护');
});
test('--box top 可强制俯视图框', () => {
  const a = readDrawing(path.join(root, 'fixtures/bearing-support.jpg'), {
    boxes: { top: [57, 532, 307, 718] }, len: 'top.w=62',
  });
  assert.equal(a.views.top.bbox.w, 251);
  assert.equal(a.views.top.bbox.h, 187);
  assert.ok(Math.abs(a.views.top.bbox.w * a.scale.mmPerPx - 62) < 1e-6);
});


test('齿轮泵体：主+侧配对、A-A 全剖/局部剖进 extras', () => {
  const g = readDrawing(path.join(root, 'fixtures/gear-pump-body.png'), {});
  assert.equal(g.layout.kind, 'pair');
  assert.ok(g.views.front && g.views.side && !g.views.top);
  assert.equal(g.views.front.bbox.w, 250);
  assert.equal(g.views.front.bbox.h, 270);
  assert.equal(g.views.side.bbox.w, 236);
  const secs = g.extras.filter((e) => e.section && e.section.type !== 'none');
  assert.ok(secs.some((e) => e.section.type === 'full'), 'A-A 应识别为全剖');
  assert.ok(secs.some((e) => e.section.type === 'local'), '局部剖视图应识别为局部剖');
  assert.ok(!g.diagnostics.warnings.some((w) => w.includes('未检出剖面线')));
});
console.log('\n[model 建模]');
test('spec 校验：缺 z.total 报错，未知特征类型报错', () => {
  assert.throws(() => normalizeSpec({ features: [] }), /z\.total/);
  assert.throws(() => normalizeSpec({ z: { total: 10 }, features: [{ type: 'bogus' }] }), /未知类型/);
});
test('体素+网格：10×10×10 立方体，面数与体积闭合', () => {
  const sil = createMask(10, 10, 1);
  const top = { bbox: { w: 10, h: 10 }, silhouette: sil };
  const spec = normalizeSpec({ z: { baseTop: 10, total: 10 }, baseProfile: 'rect', features: [] });
  const vox = voxelize(spec, top, { res: 10, mmPerPx: 1 });
  assert.ok(Math.abs(vox.dims.X - 10) < 1e-6 && Math.abs(vox.dims.Z - 10) < 1e-6);
  assert.ok(Math.abs(vox.volume - 1000) < 1e-6);
  const mesh = voxelToMesh(vox);
  assert.equal(mesh.count, 6, '一个立方体应合并为 6 个面');
});
test('build：轴承支座 62×46.2×45（--box top + --len）', () => {
  const r = buildFromSpec(path.join(root, 'fixtures/bearing-support.jpg'),
    path.join(root, 'fixtures/bearing-support.spec.json'),
    { boxes: { top: [57, 532, 307, 718] }, len: 'top.w=62', res: 90, out: path.join(root, 'out/_test_bearing') });
  assert.ok(Math.abs(r.vox.dims.X - 62) < 0.4, `X=${r.vox.dims.X}`);
  assert.ok(Math.abs(r.vox.dims.Y - 46.2) < 0.6, `Y=${r.vox.dims.Y}`);
  assert.ok(Math.abs(r.vox.dims.Z - 45) < 0.6, `Z=${r.vox.dims.Z}`);
  assert.ok(r.vox.volume > 20000 && r.vox.volume < 50000, `volume=${r.vox.volume}`);
  for (const k of ['json', 'obj', 'axonometric', 'prompt']) assert.ok(fs.existsSync(r.files[k]), `缺 ${k}`);
  assert.ok(fs.existsSync(path.join(r.outDir, 'reading.json')));
});
test('build：摇臂 472×~254×~114', () => {
  const r = buildFromSpec(path.join(root, 'fixtures/rocker-arm.jpg'),
    path.join(root, 'fixtures/rocker-arm.spec.json'),
    { res: 90, out: path.join(root, 'out/_test_rocker') });
  assert.ok(Math.abs(r.vox.dims.X - 472) < 6, `X=${r.vox.dims.X}`);
  assert.ok(Math.abs(r.vox.dims.Y - 254) < 6, `Y=${r.vox.dims.Y}`);
  assert.ok(Math.abs(r.vox.dims.Z - 114) < 6, `Z=${r.vox.dims.Z}`);
  assert.ok(r.vox.volume > 3.5e6 && r.vox.volume < 4.5e6, `volume=${r.vox.volume}`);
});

// 清理测试输出
for (const d of ['out/_test_bearing', 'out/_test_rocker']) {
  try { fs.rmSync(path.join(root, d), { recursive: true, force: true }); } catch { /* ignore */ }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${'='.repeat(40)}\n通过 ${results.length - failed.length}，失败 ${failed.length}`);
if (failed.length) {
  for (const f of failed) console.log(`FAIL ${f.name}: ${f.err.stack}`);
  process.exit(1);
}
console.log('全部通过 ✅');
