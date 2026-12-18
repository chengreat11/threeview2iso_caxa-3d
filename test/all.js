// 统一测试入口：主库回归 + 快照回归 + CAXA 离线单测（不启动 CAXA）。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const suites = [
  ['主库回归', 'test/run.js'],
  ['IR / 预检', 'test/ir.js'],
  ['参数化 spec', 'test/params.js'],
  ['快照回归', 'test/snapshot.js'],
  ['STEP 导出', 'test/step.js'],
  ['CAXA 离线单测', 'caxa-com/test/offline.js'],
];

let failed = 0;
for (const [name, file] of suites) {
  console.log(`\n===== ${name} (${file}) =====`);
  const r = spawnSync(process.execPath, [path.join(root, file)], {
    cwd: root,
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    failed++;
    console.error(`✘ ${name} 失败（exit=${r.status}）`);
  }
}

if (failed) {
  console.error(`\n${failed} 个测试套件失败`);
  process.exit(1);
}
console.log('\n全部测试套件通过 ✅');
