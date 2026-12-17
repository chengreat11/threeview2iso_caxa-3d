// 用 .NET Framework 的 csc 编译 CAXA COM 宿主（CaxaComHost.exe）。
// 需要本机已安装 CAXA 3D 2024（提供 interop.ICApiIronCAD.dll）。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const csc = process.env.CAXA_CSC || 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const caxaBin = process.env.CAXA_BIN || 'D:\\Program Files\\CAXA\\CAXA 3D\\2024\\bin';
const interopSrc = process.env.CAXA_INTEROP || path.join(caxaBin, 'interop.ICApiIronCAD.dll');

function fail(msg) {
  console.error('✘ ' + msg);
  process.exit(1);
}

if (!fs.existsSync(csc)) fail(`找不到 .NET Framework csc：${csc}（可用环境变量 CAXA_CSC 覆盖）`);
if (!fs.existsSync(interopSrc)) fail(`找不到 ICAPI interop 程序集：${interopSrc}（可用 CAXA_INTEROP 覆盖）`);

const binDir = path.join(root, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const interopDst = path.join(binDir, 'interop.ICApiIronCAD.dll');
fs.copyFileSync(interopSrc, interopDst);

const src = path.join(root, 'host', 'CaxaComHost.cs');
const out = path.join(binDir, 'CaxaComHost.exe');
const args = [
  '-nologo',
  '-platform:x64',
  '-optimize+',
  `-r:${interopDst}`,
  '-r:System.Web.Extensions.dll',
  `-out:${out}`,
  src,
];
const r = spawnSync(csc, args, { encoding: 'utf8' });
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
if (r.status !== 0) fail(`csc 编译失败（exit=${r.status}）`);
console.log(`✔ 已生成 ${out}`);
console.log(`✔ 已复制 interop：${interopDst}`);
