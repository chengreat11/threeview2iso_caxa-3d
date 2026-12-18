// 快照回归：读图结果与建模结果的关键 JSON 与 test/snapshots/*.json 对比。
// 更新快照：UPDATE_SNAPSHOTS=1 node test/snapshot.js
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { readDrawing, serializeReading } from '../src/reading/index.js';
import { buildFromSpec } from '../src/build.js';

const root = process.cwd();
const snapDir = path.join(root, 'test', 'snapshots');
const update = process.env.UPDATE_SNAPSHOTS === '1' || process.argv.includes('--update');
fs.mkdirSync(snapDir, { recursive: true });

let passed = 0;
let failed = 0;

function cleanReading(json) {
  const out = structuredClone(json);
  out.file = path.basename(out.file);
  return out;
}

function cleanModel(json) {
  const out = structuredClone(json);
  if (out.source) {
    if (out.source.image) out.source.image = path.basename(out.source.image);
    if (out.source.spec) out.source.spec = path.basename(out.source.spec);
  }
  return out;
}

function check(name, actual) {
  const file = path.join(snapDir, `${name}.json`);
  const text = JSON.stringify(actual, null, 2) + '\n';
  try {
    if (update || !fs.existsSync(file)) {
      fs.writeFileSync(file, text);
      passed++;
      console.log(`  ✓ ${name}（${fs.existsSync(file) ? (update ? '已更新' : '已生成') : ''}）`);
      return;
    }
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(actual, expected);
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name}\n      ${e.message.split('\n')[0]}`);
  }
}

console.log('\n[snapshot 读图]');
for (const [name, file, opts] of [
  ['reading-rocker', 'fixtures/rocker-arm.jpg', {}],
  ['reading-bearing', 'fixtures/bearing-support.jpg', { len: 'top.w=62' }],
  ['reading-gear-pump', 'fixtures/gear-pump-body.png', {}],
]) {
  const an = readDrawing(path.join(root, file), opts);
  check(name, cleanReading(serializeReading(an)));
}

console.log('\n[snapshot 建模]');
{
  const outDir = path.join(root, 'out', '_test_snapshot');
  const r = buildFromSpec(
    path.join(root, 'fixtures/bearing-support.jpg'),
    path.join(root, 'fixtures/bearing-support.spec.json'),
    { boxes: { top: [57, 532, 307, 718] }, len: 'top.w=62', res: 90, out: outDir },
  );
  const model = JSON.parse(fs.readFileSync(r.files.json, 'utf8'));
  check('model-bearing', cleanModel(model));
  try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n快照：通过 ${passed}，失败 ${failed}`);
if (failed) process.exit(1);
