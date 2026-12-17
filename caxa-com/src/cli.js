#!/usr/bin/env node
// caxa-com 独立 CLI：
//   node caxa-com/src/cli.js build <图纸> --spec <spec.json> [选项]
// 它复用 2t3 的读图/建模实现（只导入，不修改 2t3），然后把生成的 model.json
// 通过 COM 驱动 CAXA 3D 建出实体、校验包围盒、保存 .ics 与 PNG。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFromSpec } from '../../src/build.js';
import { outlineFromMask } from './outline.js';
import { createCaxaAdapter, UnsupportedFeatureError } from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const caxaRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(caxaRoot, '..');

const HELP = `caxa-com: 2t3 → CAXA 3D COM 独立接入

用法:
  node caxa-com/src/cli.js build <图纸.png|jpg> --spec <spec.json> [选项]
  node caxa-com/src/cli.js host-status

选项:
  -o, --out <dir>        输出目录（默认 caxa-com/out/<图纸名>）
  --spec <file>          2t3 spec JSON（必需）
  --res <n>              体素分辨率（默认 200）
  --box <role=x0,y0,x1,y1>   指定视图区域（可重复，同 tvi）
  --len <key=mm>         已知尺寸标定（同 tvi）
  --scale <mm/px>        比例（同 tvi）
  --third-angle          第三角投影（同 tvi）
  --allow-partial        遇到 COM 不支持的 feature 时跳过并继续（默认报错）
  --tolerance <mm>       包围盒校验容差（默认 1.0）
  --no-visible           新建场景不显示窗口
  --keep-open           结束后不关闭 CAXA
  --debug               打印宿主调试信息
`;

function parseArgs(argv) {
  const opts = { boxes: {} };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '-h': case '--help': opts.help = true; break;
      case '-o': case '--out': opts.out = next(); break;
      case '--spec': opts.spec = next(); break;
      case '--res': opts.res = parseInt(next(), 10); break;
      case '--scale': opts.scale = parseFloat(next()); break;
      case '--len': opts.len = next(); break;
      case '--third-angle': opts.thirdAngle = true; break;
      case '--allow-partial': opts.allowPartial = true; break;
      case '--tolerance': opts.tolerance = parseFloat(next()); break;
      case '--no-visible': opts.visible = false; break;
      case '--keep-open': opts.keepApp = true; break;
      case '--debug': opts.debug = true; break;
      case '--box': {
        const v = next() || '';
        const m = v.match(/^(front|top|side)\s*=\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)$/);
        if (!m) throw new Error(`--box 格式应为 <front|top|side>=x0,y0,x1,y1，收到 "${v}"`);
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

function objBBox(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let n = 0;
  for (const line of lines) {
    if (!line.startsWith('v ')) continue;
    const p = line.trim().split(/\s+/).slice(1).map(Number);
    if (p.length < 3 || p.slice(0, 3).some((v) => !Number.isFinite(v))) continue;
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i];
      if (p[i] > max[i]) max[i] = p[i];
    }
    n++;
  }
  if (!n) return null;
  return { min, max, size: max.map((v, i) => v - min[i]) };
}

async function cmdBuild(parsed) {
  const { opts, rest } = parsed;
  const image = rest[1];
  if (!image) throw new Error('缺少图纸文件');
  if (!opts.spec) throw new Error('build 需要 --spec <spec.json>');
  const imageAbs = path.resolve(image);
  const specAbs = path.resolve(opts.spec);
  const outDir = path.resolve(opts.out || path.join(caxaRoot, 'out', path.basename(image, path.extname(image))));
  fs.mkdirSync(outDir, { recursive: true });

  // 1) 复用 2t3 的读图 + 体素建模（只读导入，不改 2t3 代码）
  const r = buildFromSpec(imageAbs, specAbs, {
    ...opts,
    res: opts.res ?? 200,
    out: outDir,
  });
  const { analysis, spec } = r;
  const top = analysis.views.top;
  if (!top) throw new Error('没有识别到俯视图');
  const mmPerPx = analysis.scale.mmPerPx ?? 1;
  const dims = {
    X: Number((top.bbox.w * mmPerPx).toFixed(4)),
    Y: Number((top.bbox.h * mmPerPx).toFixed(4)),
    Z: Number(spec.z.total),
  };

  // 2) 俯视剪影 → CAXA 闭合轮廓
  let baseContours = null;
  if (spec.z.baseTop > 0 && spec.baseProfile === 'silhouette') {
    baseContours = outlineFromMask(top.silhouette, dims, { epsilonPx: opts.epsilonPx ?? 0.75 });
  }

  const model = JSON.parse(fs.readFileSync(r.files.json, 'utf8'));
  // 2t3 model.json 的 dims 是视图/体素网格包络，不一定等于实体紧包围盒；
  // 用同一份 model.obj 顶点的真实包围盒作为校验基准（更严格也更合理）。
  const expectedBBox = objBBox(r.files.obj);

  // 3) COM 驱动 CAXA
  const adapter = createCaxaAdapter({
    visible: opts.visible !== false,
    debug: opts.debug,
    allowPartial: !!opts.allowPartial,
    keepApp: !!opts.keepApp,
    tolerance: opts.tolerance ?? 1.0,
  });
  const status = await adapter.connect();
  console.log(`CAXA COM 已连接（version=${status.version}，startedByHost=${status.startedByHost}）`);
  const report = await adapter.buildModel(model, {
    spec,
    dims,
    baseContours,
    expectedBBox,
    allowPartial: !!opts.allowPartial,
    tolerance: opts.tolerance ?? 1.0,
    visible: opts.visible !== false,
  });

  const saved = await adapter.save(path.join(outDir, 'part.ics'));
  const png = await adapter.capture(path.join(outDir, 'part.png'), {
    width: opts.width ?? 1400,
    height: opts.height ?? 1000,
  });
  await adapter.close();

  report.outputs = { ics: saved, png };
  fs.writeFileSync(path.join(outDir, 'caxa-report.json'), JSON.stringify(report, null, 2));

  console.log('✔ CAXA 建模完成');
  console.log(`  步骤 ${report.steps.length} 步，警告 ${report.warnings.length} 条`);
  for (const w of report.warnings) console.log('  ⚠ ' + w);
  if (report.verify) {
    const v = report.verify;
    console.log(`  包围盒 ${v.pass ? 'PASS' : 'FAIL'}：实测 ${v.measured.map((n) => n.toFixed(2)).join(' × ')}，期望 ${v.expected.map((n) => n.toFixed(2)).join(' × ')}（基准：${v.reference || 'dims'}，容差 ${v.tolerance}）`);
  }
  console.log(`  ICS: ${saved}`);
  console.log(`  PNG: ${png}`);
  console.log(`  报告: ${path.join(outDir, 'caxa-report.json')}`);
  if (report.verify && !report.verify.pass) process.exitCode = 1;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    console.error('用 --help 查看用法');
    process.exit(2);
  }
  const { opts, rest } = parsed;
  if (opts.help || !rest.length) {
    console.log(HELP);
    process.exit(opts.help ? 0 : 2);
  }
  try {
    if (rest[0] === 'build') {
      await cmdBuild(parsed);
      return;
    }
    if (rest[0] === 'host-status') {
      const adapter = createCaxaAdapter({ visible: false, debug: opts.debug });
      const st = await adapter.connect();
      console.log(JSON.stringify(st, null, 2));
      await adapter.close();
      return;
    }
    throw new Error(`未知命令 "${rest[0]}"（支持 build / host-status）`);
  } catch (e) {
    console.error(`✘ 失败: ${e.message}`);
    if (e instanceof UnsupportedFeatureError) {
      console.error('  提示：可加 --allow-partial 跳过不支持的 feature（结果会标记为未通过包围盒校验）');
    }
    if (opts.debug) console.error(e.stack);
    process.exit(1);
  }
}

main();

export { parseArgs };
