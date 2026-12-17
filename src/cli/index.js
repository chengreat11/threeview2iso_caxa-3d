#!/usr/bin/env node
// CLI：tvi read（读图）/ tvi build（半自动堆叠建模）
import fs from 'node:fs';
import path from 'node:path';
import { readDrawing, serializeReading } from '../reading/index.js';
import { buildFromSpec } from '../build.js';
import { writeReading } from '../output/index.js';
import { VERSION } from '../index.js';

const HELP = `threeview2iso v${VERSION} —— 三视图工程图 → 读图 → 三维重建 → 轴测图 + 建模任务书

用法:
  tvi read  <图纸.png|jpg> [选项]     读图：视图切分/角色判定/剖视检测/圆/标注/比例
  tvi build <图纸> --spec <spec.json> [选项]   半自动堆叠建模（俯视剪影 + spec 特征）

通用选项:
  -o, --out <dir>        输出目录（默认 out/<图纸名>）
  --scale <mm/px>        比例：多少毫米每像素
  --len <key=mm>         用已知尺寸标定，如 --len top.w=62 / --len front.w=160
  --box <role=x0,y0,x1,y1>
                         手动指定视图区域（role: front/top/side，可重复）
  --third-angle          按第三角投影解析（默认第一角 / GB）
  --json                 只打印 JSON（read）

build 额外选项:
  --res <n>              体素分辨率（最长边体素数，默认 180，越大越精细越慢）
  --width / --height     轴测图输出像素（默认 1500x1050）
  --view <iso|iso-x|iso-y|iso-xy>
                         轴测视角：默认 iso（从 +X+Y+Z 看）；iso-x 从 -X 侧看；iso-y 从 -Y 侧看；iso-xy 从 -X-Y 侧看

示例:
  tvi read  fixtures/rocker-arm.jpg -o out/rocker-arm
  tvi read  fixtures/bearing-support.jpg -o out/bearing -o out/bearing-support --len top.w=62
  tvi build fixtures/bearing-support.jpg --spec fixtures/bearing-support.spec.json \\
            --box top=57,532,307,718 --len top.w=62 --res 200 -o out/bearing-build
`;

function parseArgs(argv) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '-o':
      case '--out':
        opts.out = next();
        break;
      case '--scale':
        opts.scale = parseFloat(next());
        break;
      case '--len':
        opts.len = next();
        break;
      case '--third-angle':
        opts.thirdAngle = true;
        break;
      case '--res':
        opts.res = parseInt(next(), 10);
        break;
      case '--view':
        opts.view = next();
        break;
      case '--width':
        opts.width = parseInt(next(), 10);
        break;
      case '--height':
        opts.height = parseInt(next(), 10);
        break;
      case '--spec':
        opts.spec = next();
        break;
      case '--json':
        opts.json = true;
        break;
      case '--box': {
        const v = next() || '';
        const m = v.match(/^(front|top|side)\s*=\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)$/);
        if (!m) throw new Error(`--box 格式应为 <front|top|side>=x0,y0,x1,y1，收到 "${v}"`);
        opts.boxes = opts.boxes || {};
        opts.boxes[m[1]] = [+m[2], +m[3], +m[4], +m[5]];
        break;
      }
      default:
        if (a.startsWith('-')) throw new Error(`未知选项: ${a}`);
        rest.push(a);
    }
  }
  return { opts, rest };
}

function summaryLines(an) {
  const L = [];
  L.push(`图纸 ${an.file}  ${an.sheet.w}×${an.sheet.h}`);
  L.push(`线宽 ${an.lineWidth.bimodal ? '双峰·可分离' : '单峰·退回全墨迹'}（粗线占比 ${(an.lineWidth.thickRatio * 100).toFixed(0)}%，阈值 ${an.lineWidth.threshold}px）`);
  L.push(`排布 ${an.layout.kind}：主视图 ${an.views.front ? '✓' : '—'}，俯视图 ${an.views.top ? '✓' : '—'}，侧视图 ${an.views.side ? '✓' : '—'}，三视图齐全 ${an.layout.threeViewReady ? '是' : '否'}${an.layout.score != null ? `，置信度 ${an.layout.score}` : ''}`);
  for (const role of ['front', 'top', 'side']) {
    const v = an.views[role];
    if (!v) continue;
    const b = v.bbox;
    const sec = v.section;
    const secTxt = sec && sec.type !== 'none' ? `剖视=${sec.type}（runs ${sec.runs}, asym ${sec.asym}, lines ${sec.lines}, src ${sec.source}）` : '未检出剖视';
    L.push(`  ${role.padEnd(5)} x=${b.x0}..${b.x1} y=${b.y0}..${b.y1}  ${b.w}×${b.h}  ${secTxt}  圆 ${v.circles.length} 个${v.circles.length ? `：${v.circles.map((c) => `Ø${c.dPx}@(${c.cxGlobal},${c.cyGlobal})`).join(' ')}` : ''}`);
    if (v.lineWidth.fallbackReason) L.push(`        · ${v.lineWidth.fallbackReason}`);
  }
  for (const e of an.extras) {
    const b = e.bbox;
    L.push(`  extra x=${b.x0}..${b.x1} y=${b.y0}..${b.y1}  ${b.w}×${b.h}  （未归属：可能是剖视/局部视图）`);
  }
  L.push(`标注（细线启发式）文字块 ${an.annotations.textLike}、长直线 ${an.annotations.straightLong}、其他 ${an.annotations.other}`);
  L.push(`比例 ${an.scale.how}`);
  for (const w of an.diagnostics.warnings) L.push(`⚠ ${w}`);
  return L;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    console.error('用 --help 查看用法');
    process.exit(2);
  }
  const { opts, rest } = parsed;
  if (opts.version) {
    console.log(VERSION);
    return;
  }
  if (opts.help || !rest.length) {
    console.log(HELP);
    process.exit(opts.help ? 0 : 2);
  }
  const cmd = rest[0];
  const file = rest[1];
  try {
    if (cmd === 'read') {
      if (!file) throw new Error('缺少图纸文件');
      const an = readDrawing(file, opts);
      const outDir = opts.out || path.join('out', path.basename(file, path.extname(file)));
      if (!opts.json) writeReading(an, outDir);
      if (opts.json) {
        console.log(JSON.stringify(serializeReading(an), null, 2));
      } else {
        for (const line of summaryLines(an)) console.log(line);
        console.log(`输出 reading.json / reading.png → ${outDir}`);
      }
      return;
    }
    if (cmd === 'build') {
      if (!file) throw new Error('缺少图纸文件');
      if (!opts.spec) throw new Error('build 需要 --spec <spec.json>');
      const r = buildFromSpec(file, opts.spec, { ...opts, out: opts.out || path.join('out', path.basename(file, path.extname(file))) });
      const d = r.vox.dims;
      console.log(`✔ 建模完成 ${file} → ${r.outDir}`);
      console.log(`  尺寸 X ${d.X.toFixed(1)} × Y ${d.Y.toFixed(1)} × Z ${d.Z.toFixed(1)}（${r.vox.nx}×${r.vox.ny}×${r.vox.nz} 体素，步长 ${r.vox.step.toFixed(2)}，体积 ${(r.vox.volume / 1000).toFixed(1)} cm³）`);
      console.log(`  文件: ${Object.values(r.files).map((f) => path.basename(f)).join(' / ')} + reading.json/reading.png`);
      for (const w of r.analysis.diagnostics.warnings) console.log(`  ⚠ ${w}`);
      return;
    }
    throw new Error(`未知命令 "${cmd}"（支持 read / build）`);
  } catch (e) {
    console.error(`✘ 失败: ${e.message}`);
    if (process.env.TVI_DEBUG) console.error(e.stack);
    process.exit(1);
  }
}

main();
