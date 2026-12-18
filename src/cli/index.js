#!/usr/bin/env node
// 统一 CLI：tvi read（读图）/ tvi build（spec 建模）/ tvi caxa build|status（CAXA COM）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDrawing, serializeReading } from '../reading/index.js';
import { buildFromSpec } from '../build.js';
import { writeReading } from '../output/index.js';
import { VERSION } from '../index.js';
import { UnsupportedFeatureError, UnsupportedFeaturesError } from '../adapters/caxa/index.js';
import { runCaxaBuild, runCaxaStatus } from './caxa.js';

const HELP = `threeview2iso v${VERSION} —— 三视图工程图 → 读图 → 三维重建 → 轴测图 + 建模任务书

用法:
  tvi read  <图纸.png|jpg> [选项]     读图：视图切分/角色判定/剖视检测/圆/标注/比例
  tvi build <图纸> --spec <spec.json> [选项]   半自动堆叠建模（俯视剪影 + spec 特征）
  tvi step  <图纸> --spec <spec.json> [选项]   建模并导出精确 STEP（OCCT 内核，支持 X/Y/Z 向拉伸）
  tvi caxa build <图纸> --spec <spec.json> [选项]  经 CAXA 3D COM 建实体、校验、存盘/截图
  tvi caxa status                     检查 CAXA COM 连接与场景状态

通用选项:
  -o, --out <dir>        输出目录（默认 out/<图纸名>；caxa build 默认 caxa-com/out/<图纸名>）
  --scale <mm/px>        比例：多少毫米每像素
  --len <key=mm>         用已知尺寸标定，如 --len top.w=62 / --len front.w=160
  --box <role=x0,y0,x1,y1>
                         手动指定视图区域（role: front/top/side，可重复）
  --third-angle          按第三角投影解析（默认第一角 / GB）
  --json                 只打印 JSON（read）

build 额外选项:
  --res <n>              体素分辨率（最长边体素数，默认 180，越大越精细越慢；caxa build 默认 200）
  --step                 同时导出精确 STEP（model.step，OCCT 后端，支持任意轴 prism）
  --step-out <file>      指定 STEP 输出路径（隐含 --step）
  --allow-unscaled       允许比例未标定时按 1px=1mm 导出 STEP（默认拒绝）
  --volume-tolerance <r> STEP 精确体积与体素预览体积的相对容差（默认 0.15）
  --width / --height     轴测图输出像素（默认 1500x1050）
  --view <iso|iso-x|iso-y|iso-xy>
                         轴测视角：默认 iso（从 +X+Y+Z 看）；iso-x 从 -X 侧看；iso-y 从 -Y 侧看；iso-xy 从 -X-Y 侧看

caxa build 额外选项:
  --allow-partial        遇到 CAXA 不支持的 feature 时跳过并继续（默认预检阶段就报错退出）
  --tolerance <mm>       包围盒校验容差（默认 1.0）
  --no-visible           新建隐藏场景（不弹 CAXA 窗口）
  --keep-open            结束后不关闭 CAXA
  --debug                打印宿主调试信息

示例:
  tvi read  fixtures/rocker-arm.jpg -o out/rocker-arm
  tvi build fixtures/bearing-support.jpg --spec fixtures/bearing-support.spec.json \\
            --box top=57,532,307,718 --len top.w=62 --res 200 -o out/bearing-build
  tvi step  fixtures/bearing-support.jpg --spec fixtures/bearing-support.spec.json \\
            --box top=57,532,307,718 --len top.w=62 -o out/bearing-step
  tvi caxa build fixtures/rocker-arm.jpg --spec fixtures/rocker-arm.spec.json -o caxa-com/out/rocker-com
`;

export function parseArgs(argv) {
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
      case '--allow-partial':
        opts.allowPartial = true;
        break;
      case '--tolerance':
        opts.tolerance = parseFloat(next());
        break;
      case '--no-visible':
        opts.visible = false;
        break;
      case '--keep-open':
        opts.keepApp = true;
        break;
      case '--debug':
        opts.debug = true;
        break;
      case '--step':
        opts.step = true;
        break;
      case '--step-out':
        opts.stepOut = next();
        opts.step = true;
        break;
      case '--allow-unscaled':
        opts.allowUnscaled = true;
        break;
      case '--volume-tolerance':
        opts.volumeTolerance = parseFloat(next());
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

function meshBBox(quads) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const q of quads) {
    for (const p of q.v) {
      for (let i = 0; i < 3; i++) {
        if (p[i] < min[i]) min[i] = p[i];
        if (p[i] > max[i]) max[i] = p[i];
      }
    }
  }
  return { min, max, size: max.map((v, i) => v - min[i]) };
}

export async function runCli(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    console.error(e.message);
    console.error('用 --help 查看用法');
    return 2;
  }
  const { opts, rest } = parsed;
  if (opts.version) {
    console.log(VERSION);
    return 0;
  }
  if (opts.help || !rest.length) {
    console.log(HELP);
    return opts.help ? 0 : 2;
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
      return 0;
    }
    if (cmd === 'build' || cmd === 'step') {
      if (!file) throw new Error('缺少图纸文件');
      if (!opts.spec) throw new Error('build 需要 --spec <spec.json>');
      if (cmd === 'step') opts.step = true;
      const r = buildFromSpec(file, opts.spec, { ...opts, out: opts.out || path.join('out', path.basename(file, path.extname(file))) });
      const d = r.vox.dims;
      console.log(`✔ 建模完成 ${file} → ${r.outDir}`);
      console.log(`  尺寸 X ${d.X.toFixed(1)} × Y ${d.Y.toFixed(1)} × Z ${d.Z.toFixed(1)}（${r.vox.nx}×${r.vox.ny}×${r.vox.nz} 体素，步长 ${r.vox.step.toFixed(2)}，体积 ${(r.vox.volume / 1000).toFixed(1)} cm³）`);
      console.log(`  文件: ${Object.values(r.files).map((f) => path.basename(f)).join(' / ')} + reading.json/reading.png`);
      if (opts.step) {
        const scaleKnown = !!r.analysis.scale.scaleKnown;
        if (!scaleKnown && !opts.allowUnscaled) {
          throw new Error('导出 STEP 需要已知比例：请用 --scale <mm/px> 或 --len <key=mm> 标定；确实要按 1px=1mm 导出请加 --allow-unscaled');
        }
        if (!scaleKnown) console.log('  ⚠ 比例未标定：按 --allow-unscaled 以 1 像素 = 1 mm 写出');
        const { exportStepFromIR } = await import('../backends/occt.js');
        const stepFile = opts.stepOut ? path.resolve(opts.stepOut) : path.join(r.outDir, 'model.step');
        const step = await exportStepFromIR(r.ir, stepFile);
        r.files.step = step.file;
        console.log(`  STEP: ${step.file}（${step.bytes} bytes，${step.format}，${step.steps.length} 个特征；回读包围盒 ${step.verify.pass ? 'PASS' : 'FAIL'}，偏差 ${step.verify.worstCornerDeviation}）`);

        // ---- 尺寸可信度校验：精确实体 vs 体素预览 ----
        const expBox = meshBBox(r.mesh.quads);
        const bboxTol = Number.isFinite(opts.tolerance) ? opts.tolerance : Math.max(0.5, r.vox.step * 1.5);
        const cornerDev = Math.max(
          0, ...['min', 'max'].flatMap((k) => expBox[k].map((v, i) => Math.abs(v - step.bbox[k][i]))),
        );
        const bboxPass = cornerDev <= bboxTol;
        const voxelVol = r.vox.volume;
        const exactVol = step.volume;
        const volRelDiff = Number.isFinite(exactVol) && exactVol > 0
          ? Math.abs(exactVol - voxelVol) / exactVol
          : null;
        const volTol = Number.isFinite(opts.volumeTolerance) ? opts.volumeTolerance : 0.15;
        const volPass = volRelDiff == null ? null : volRelDiff <= volTol;
        const check = {
          schemaVersion: 1,
          file: step.file,
          bytes: step.bytes,
          format: step.format,
          featureCount: step.steps.length,
          units: scaleKnown ? (r.spec.units || 'mm') : 'px(as mm)',
          checks: {
            scale: { pass: scaleKnown || !!opts.allowUnscaled, scaleKnown, allowUnscaled: !!opts.allowUnscaled, how: r.analysis.scale.how },
            bbox: {
              pass: bboxPass,
              tolerance: bboxTol,
              reference: 'voxel mesh tight bbox (model.obj)',
              expected: expBox,
              exact: { min: step.bbox.min, max: step.bbox.max, size: step.bbox.size },
              worstCornerDeviation: cornerDev,
            },
            volume: {
              pass: volPass,
              tolerance: volTol,
              voxel: voxelVol / 1000,
              exact: Number.isFinite(exactVol) ? exactVol / 1000 : null,
              unit: 'cm³',
              relDiff: volRelDiff,
            },
            roundTrip: step.verify,
          },
        };
        fs.writeFileSync(path.join(r.outDir, 'step-report.json'), JSON.stringify(check, null, 2));
        const sizeTxt = (b) => b.size.map((v) => v.toFixed(2)).join(' × ');
        console.log(`  尺寸校核：精确 ${sizeTxt(step.bbox)} vs 预览 ${sizeTxt(expBox)}（容差 ${bboxTol.toFixed(2)}，最大角点偏差 ${cornerDev.toFixed(3)}）${bboxPass ? 'PASS' : 'FAIL'}`);
        if (volPass == null) {
          console.log('  体积校核：精确体积不可用，跳过');
        } else {
          console.log(`  体积校核：精确 ${(exactVol / 1000).toFixed(2)} cm³ vs 体素预览 ${(voxelVol / 1000).toFixed(2)} cm³（相对差 ${(volRelDiff * 100).toFixed(1)}%，容差 ${(volTol * 100).toFixed(0)}%）${volPass ? 'PASS' : 'FAIL'}`);
        }
        console.log(`  报告: ${path.join(r.outDir, 'step-report.json')}`);
        if (!step.verify.pass || !bboxPass || volPass === false) return 1;
      }
      for (const w of r.analysis.diagnostics.warnings) console.log(`  ⚠ ${w}`);
      return 0;
    }
    if (cmd === 'caxa') {
      const sub = rest[1];
      if (sub === 'build') return await runCaxaBuild({ opts, rest });
      if (sub === 'status' || sub === 'host-status') return await runCaxaStatus({ opts, rest });
      throw new Error(`未知 caxa 子命令 "${sub || ''}"（支持 build / status）`);
    }
    throw new Error(`未知命令 "${cmd}"（支持 read / build / caxa）`);
  } catch (e) {
    console.error(`✘ 失败: ${e.message}`);
    if (e instanceof UnsupportedFeaturesError) {
      console.error('  提示：可加 --allow-partial 跳过不支持的特征（结果会标记为未通过校验）；或按提示换用替代建模路线。');
    } else if (e instanceof UnsupportedFeatureError) {
      console.error('  提示：可加 --allow-partial 跳过不支持的 feature（结果会标记为未通过包围盒校验）');
    }
    if (process.env.TVI_DEBUG || opts.debug) console.error(e.stack);
    return 1;
  }
}

// 直接运行本文件时才执行（被 caxa-com/src/cli.js 导入时不自动执行）
const isDirectRun = process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isDirectRun) {
  runCli(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
