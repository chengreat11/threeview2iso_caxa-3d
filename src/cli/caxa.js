// CAXA 子命令：把主库的读图/规划结果经 COM 驱动 CAXA 3D 建实体、校验、保存。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFromSpec } from '../build.js';
import { preflightIR } from '../model/ir.js';
import { createCaxaAdapter, caxaCapabilities, UnsupportedFeaturesError } from '../adapters/caxa/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(__dirname, '..', '..');

export function objBBox(file) {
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

// parsed = { opts, rest }，rest = ['caxa', 'build', <image>]
export async function runCaxaBuild(parsed) {
  const { opts, rest } = parsed;
  const image = rest[2];
  if (!image) throw new Error('缺少图纸文件');
  if (!opts.spec) throw new Error('caxa build 需要 --spec <spec.json>');
  const imageAbs = path.resolve(image);
  const specAbs = path.resolve(opts.spec);
  const outDir = path.resolve(opts.out || path.join(repoRoot, 'caxa-com', 'out', path.basename(image, path.extname(image))));
  fs.mkdirSync(outDir, { recursive: true });

  // 1) 复用主库：读图 + 规划 IR + 体素预览
  const r = buildFromSpec(imageAbs, specAbs, {
    ...opts,
    res: opts.res ?? 200,
    out: outDir,
  });
  const { ir } = r;
  if (!r.analysis.views.top) throw new Error('没有识别到俯视图');

  // 2) 启动 CAXA 之前先预检能力：一次性列出所有不支持的特征
  const preflight = preflightIR(ir, caxaCapabilities);
  if (!preflight.ok && !opts.allowPartial) {
    throw new UnsupportedFeaturesError(preflight.unsupported);
  }
  if (!preflight.ok) {
    console.log(`⚠ CAXA 后端不支持 ${preflight.unsupported.length} 个特征，--allow-partial 将跳过它们：`);
    for (const u of preflight.unsupported) console.log(`  - ${u.id} ${u.summary}：${u.reason}`);
  }

  // 3) 校验基准：model.obj 顶点紧包围盒（model.json 的 dims 是体素网格包络）
  const model = JSON.parse(fs.readFileSync(r.files.json, 'utf8'));
  const expectedBBox = objBBox(r.files.obj);

  // 4) COM 驱动 CAXA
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
    ir,
    dims: ir.dims,
    expectedBBox,
    allowPartial: !!opts.allowPartial,
    tolerance: opts.tolerance ?? 1.0,
    visible: opts.visible !== false,
  });
  report.preflight = preflight;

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
  return report.verify && !report.verify.pass ? 1 : 0;
}

// parsed.rest = ['caxa', 'status']
export async function runCaxaStatus(parsed) {
  const adapter = createCaxaAdapter({ visible: false, debug: parsed.opts.debug });
  const st = await adapter.connect();
  console.log(JSON.stringify(st, null, 2));
  await adapter.close();
  return 0;
}
