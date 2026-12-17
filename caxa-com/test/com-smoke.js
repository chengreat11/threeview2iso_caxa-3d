// 真实 CAXA COM 冒烟测试：连接 → 新建隐藏场景 → 创建/布尔/测量 → 保存 .ics → 截图 PNG。
// 运行前不要手动开着 CAXA（或关闭它）；脚本会自动以 bin 为工作目录启动 /Automation 实例。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCaxaAdapter } from '../src/adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'out', 'smoke');
fs.mkdirSync(outDir, { recursive: true });

const adapter = createCaxaAdapter({ visible: false, debug: process.env.CAXA_COM_DEBUG === '1' });
let ok = false;
try {
  const st = await adapter.connect();
  console.log(`connect ok: version=${st.version} startedByHost=${st.startedByHost} pid=${st.processId}`);
  await adapter.newScene({ visible: false });
  console.log('newScene ok');

  // 直接调用底层命令（通过 ComClient）
  const r1 = await adapter.applyStep(
    { op: 'add_box', params: { type: 'add_box', x: [0, 100], y: [0, 50], z: [0, 20] } },
    { X: 100, Y: 50, Z: 60 },
  );
  console.log('block:', r1.measure.size.map((n) => +n.toFixed(2)));
  assert.deepEqual(r1.measure.size.map((n) => Math.round(n)), [100, 50, 20]);

  // 加一个圆柱再验证包围盒
  const r2 = await adapter.applyStep(
    { op: 'boss', params: { type: 'boss', at: [50, 25], d: 30, z: [0, 60] } },
    { X: 100, Y: 50, Z: 60 },
  );
  console.log('boss:', r2.measure.size.map((n) => +n.toFixed(2)));
  assert.deepEqual(r2.measure.size.map((n) => Math.round(n)), [100, 50, 60]);

  // 布尔减孔
  const r3 = await adapter.applyStep(
    { op: 'bore', params: { type: 'bore', at: [50, 25], d: 12, z: [0, 60] } },
    { X: 100, Y: 50, Z: 60 },
  );
  console.log('bore:', r3.measure.size.map((n) => +n.toFixed(2)));

  const ics = await adapter.save(path.join(outDir, 'smoke.ics'));
  const png = await adapter.capture(path.join(outDir, 'smoke.png'), { width: 800, height: 600 });
  console.log('saved:', ics, png);
  assert.ok(fs.statSync(ics).size > 1000, 'ics 文件应非空');
  const pngSig = fs.readFileSync(png).subarray(0, 8);
  assert.deepEqual([...pngSig], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'capture 输出必须是真 PNG');
  ok = true;
  console.log('PASS  com smoke');
} catch (e) {
  console.error('FAIL  com smoke:', e.message);
  if (process.env.CAXA_COM_DEBUG === '1') console.error(e.stack);
  process.exitCode = 1;
} finally {
  try { await adapter.close(); } catch { /* ignore */ }
}
if (ok) console.log('done');
