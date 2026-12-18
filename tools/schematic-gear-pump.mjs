// 生成齿轮泵体「示意」spec（人工读图整理，待核验）并渲染轴测图。
// 用法: node tools/schematic-gear-pump.mjs
// 坐标（mm）: X = 轴/长度方向(0..80 机体)，Y = 120 底座长度方向(0..120)，Z 向上(0..120)
// spec 的 (x, y_top) 直接取 (X, Y)（零件关于 Y=60 对称，镜像无影响）
import fs from 'node:fs';
import path from 'node:path';
import { voxelize } from '../src/model/voxel.js';
import { voxelToMesh } from '../src/model/mesh.js';
import { renderIso } from '../src/render/iso.js';
import { writeBuild } from '../src/output/index.js';
import { normalizeSpec } from '../src/model/spec.js';
import { createMask } from '../src/core/mask.js';
import { writePNG } from '../src/core/image.js';

const root = process.cwd();
const outDir = path.join(root, 'out/gear-pump-body-build');

// ---------- 几何约定（示意，mm）----------
const BASE_X = [10, 70];      // 底座 X 方向 60（A-A 全剖：底座 60、机体 80 -> 机体在 X 向两侧各突出 10）
const BODY_X = [0, 80];       // 机体 X 方向 80
const BODY_Y = [20, 100];     // 机体 Y 方向 80（底座 Y 方向 120）
const GEAR_UP = [60, 82];     // 上齿轮中心（中心距 40）
const GEAR_DN = [60, 42];     // 下齿轮中心（Z：底座底面到 8 字中心 62，见左视图 62）
const C = [60, 62];           // 主体中心（8 字中心 / 油口中心线）
const Rc = 24;                // 齿轮腔 Ø48
const CH = 4;                 // 机体-底座连接处 45° 倒角（主视图 45°）

function circlePts(cx, cy, r, n = 64) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push([+(cx + r * Math.cos(a)).toFixed(3), +(cy + r * Math.sin(a)).toFixed(3)]);
  }
  return pts;
}

// 主体外轮廓 (y,z): Ø110 圆 ∩ |y-60|≤40
function bodyOutline() {
  const r = 55;
  const dx = 40;
  const dz = Math.sqrt(r * r - dx * dx);
  const a = Math.atan2(dz, dx);
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const th = a + ((Math.PI - 2 * a) * i) / 40;
    pts.push([+(C[0] + r * Math.cos(th)).toFixed(3), +(C[1] + r * Math.sin(th)).toFixed(3)]);
  }
  pts.push([20, +(C[1] - dz).toFixed(3)]);
  for (let i = 0; i <= 40; i++) {
    const th = Math.PI + a + ((Math.PI - 2 * a) * i) / 40;
    pts.push([+(C[0] + r * Math.cos(th)).toFixed(3), +(C[1] + r * Math.sin(th)).toFixed(3)]);
  }
  pts.push([100, +(C[1] + dz).toFixed(3)]);
  pts.push(pts[0]);
  return pts;
}

const spec = {
  name: '齿轮泵体（示意模型 v2，待人工核验）',
  units: 'mm',
  note: 'v2 按反馈修正：底座改为 60(X)×120(Y)×12（A-A 全剖：底座 60、机体 80，泵体在 X 向两侧各突出 10，底座是小的安装座）；泵体 Y 向 80（在底座 120 中间）；泵体-底座连接处 45° 倒角（主视图）；8 字齿轮腔中心高 62（左视图 62 尺寸），齿轮中心 Z=82/42（中心距 40）；腔深 30（30 +0.021/0）；轴孔 Ø18；后端 Ø45 凸台 + M30×2 螺纹孔；Rc1/2 油口在 Z=62；端面 4×M8-7H 深16、2×Ø5 销孔。局部剖/半剖里的台阶、倒角细节未全做。',
  baseProfile: 'rect',
  z: { baseTop: 0, total: 117 },
  features: [
    { type: 'add_box', x: BASE_X, y: [0, 120], z: [0, 12], label: '底座 60×120×12（X 60 / Y 120）' },
    { type: 'cut_box', x: BASE_X, y: [30, 90], z: [0, 2], label: '底面中间凹槽 60 长 × 2 深（沿 Y 中间）' },
    { type: 'add_prism', axis: 'X', range: BODY_X, points: bodyOutline(), label: '立式机体：端面外轮廓 Ø110（Y 向截到 80 宽），X 0..80，Z 向上到 117' },
    { type: 'add_box', x: BODY_X, y: BODY_Y, z: [12, 40], label: '机体下部与底座连接体（Z 12~40）' },
    // 45° 倒角：机体在 X 向两侧比底座各突出 10，倒角做主视图的 45°
    { type: 'cut_prism', axis: 'Y', range: [20, 100], points: [[0, 12], [CH, 12], [0, 12 + CH]], label: '机体-底座连接倒角 45°（左端，4×45°）' },
    { type: 'cut_prism', axis: 'Y', range: [20, 100], points: [[80, 12], [80 - CH, 12], [80, 12 + CH]], label: '机体-底座连接倒角 45°（右端，4×45°）' },
    { type: 'cut_prism', axis: 'X', range: [0, 30], points: circlePts(GEAR_UP[0], GEAR_UP[1], Rc, 64), label: '上齿轮腔 Ø48 × 深 30（自 X=0 端面）' },
    { type: 'cut_prism', axis: 'X', range: [0, 30], points: circlePts(GEAR_DN[0], GEAR_DN[1], Rc, 64), label: '下齿轮腔 Ø48 × 深 30（自 X=0 端面）' },
    { type: 'bore', axis: 'X', axisLine: { y: GEAR_UP[0], z: GEAR_UP[1] }, d: 18, x: [0, 92], label: '上轴孔 Ø18H7 贯通（示意 Ø18）' },
    { type: 'bore', axis: 'X', axisLine: { y: GEAR_DN[0], z: GEAR_DN[1] }, d: 18, x: [0, 92], label: '下轴孔 Ø18H7（示意 Ø18）' },
    { type: 'boss', axis: 'X', axisLine: { y: GEAR_UP[0], z: GEAR_UP[1] }, d: 45, x: [80, 92], label: '后端凸台 Ø45（轴封座，待确认）' },
    { type: 'bore', axis: 'X', axisLine: { y: GEAR_UP[0], z: GEAR_UP[1] }, d: 30, x: [65, 92], label: '后端 M30×2-7H 螺纹孔（示意 Ø30 孔，深约 17）' },
    { type: 'bore', axis: 'Y', axisLine: { x: 40, z: 62 }, d: 21, y: [0, 65], label: '左侧 Rc1/2 油口（示意 Ø21 孔，进齿轮腔）' },
    { type: 'bore', axis: 'Y', axisLine: { x: 40, z: 62 }, d: 21, y: [55, 120], label: '右侧 Rc1/2 油口（示意 Ø21 孔，进齿轮腔）' },
    { type: 'bore', axis: 'X', axisLine: { y: 30, z: 92 }, d: 6.8, x: [0, 16], label: '端面 4×M8-7H 深16：孔 1/4' },
    { type: 'bore', axis: 'X', axisLine: { y: 90, z: 92 }, d: 6.8, x: [0, 16], label: '4×M8 深16：孔 2/4' },
    { type: 'bore', axis: 'X', axisLine: { y: 30, z: 32 }, d: 6.8, x: [0, 16], label: '4×M8 深16：孔 3/4' },
    { type: 'bore', axis: 'X', axisLine: { y: 90, z: 32 }, d: 6.8, x: [0, 16], label: '4×M8 深16：孔 4/4' },
    { type: 'bore', axis: 'X', axisLine: { y: 40, z: 90 }, d: 5, x: [0, 10], label: '端面 2×Ø5 销孔：孔 1/2' },
    { type: 'bore', axis: 'X', axisLine: { y: 80, z: 34 }, d: 5, x: [0, 10], label: '端面 2×Ø5 销孔：孔 2/2' },
    { type: 'bore', at: [40, 15], d: 11, z: [0, 12], label: '底座安装孔 Ø11：孔 1/2 (X=40, Y=15)' },
    { type: 'bore', at: [40, 105], d: 11, z: [0, 12], label: '底座安装孔 Ø11：孔 2/2 (X=40, Y=105)' },
  ],
};

const norm = normalizeSpec(spec);
fs.writeFileSync(path.join(root, 'fixtures/gear-pump-body.spec.json'), JSON.stringify(spec, null, 2));

const top = { bbox: { w: 92, h: 120 }, silhouette: createMask(92, 120, 1) };
const res = Number(process.env.RES || 220);
const vox = voxelize(norm, top, { res, mmPerPx: 1 });
const mesh = voxelToMesh(vox);
const meta = {
  units: 'mm',
  scale: { mmPerPx: 1, scaleKnown: true, how: '示意模型（按图纸标注 mm 直接建模）' },
  source: { image: 'fixtures/gear-pump-body.png', spec: 'fixtures/gear-pump-body.spec.json', topBbox: null, usedThickOnly: true },
  diagnostics: {
    warnings: [
      '⚠ 本模型为「示意模型 v2」：底座 60×120×12、泵体 80×80、X 向两侧突出 10 并做 45° 倒角；按反馈修正，其余细节仍需人工核验',
      '⚠ 未做：局部剖/半剖里的台阶与倒角细节、齿轮腔端面台阶、螺纹牙型、圆角 R2~R3、主视图上圆下收外形（用 Ø110 截扁近似）',
    ],
  },
  isoName: 'axonometric.png',
};
fs.mkdirSync(outDir, { recursive: true });
const files = writeBuild({ spec: norm, ir: vox.ir, vox, mesh, isoCanvas: renderIso(mesh.quads, { width: 1500, height: 1050, dims: vox.dims }), meta }, outDir);
const isoX = renderIso(mesh.quads, { width: 1500, height: 1050, dims: vox.dims, mirrorX: true });
writePNG(path.join(outDir, 'axonometric-iso-x.png'), isoX);
console.log('dims', vox.dims, 'volume(cm3)', (vox.volume / 1000).toFixed(1), 'step', vox.step.toFixed(3));
console.log('files', Object.keys(files));
