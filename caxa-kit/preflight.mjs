#!/usr/bin/env node
// 30-second toolchain sanity check before spending time on a real model:
// z-offset block, boolean union/subtract, bbox readback, capture PNG, save .ics.
import fs from 'node:fs';
import path from 'node:path';
import { createClient, capturePng, bboxMm, guardExistingCaxa, listCaxaPids, mm, KIT_ROOT } from './lib/client.mjs';

const DEDICATED = process.argv.includes('--dedicated');
if (!DEDICATED) guardExistingCaxa();
const preexistingPids = DEDICATED ? listCaxaPids() : [];
const outDir = path.join(KIT_ROOT, 'out', 'preflight');
fs.mkdirSync(outDir, { recursive: true });
const t0 = Date.now();
const client = createClient();
let allowQuitInstance = !DEDICATED;
const step = (t) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${t}`);
try {
  const c = await client.callOk('connect', {});
  if (DEDICATED) {
    const ownPid = Number(c.processId);
    step(`DEDICATED: pre-existing pids=${JSON.stringify(preexistingPids)}, connected pid=${ownPid}`);
    if (preexistingPids.includes(ownPid)) {
      await client.close(false);
      throw new Error(`COM attached to pre-existing CAXA pid ${ownPid}; aborting without touching it`);
    }
    allowQuitInstance = true;
    step('DEDICATED: separate CAXA instance confirmed');
  } else {
    step(`connected CAXA pid=${c.processId} startedByHost=${c.startedByHost}`);
  }
  await client.callOk('newscene', { visible: true });
  const main = (await client.callOk('block', { x1: mm(0), y1: mm(-20), z1: mm(10), x2: mm(40), y2: mm(20), z2: mm(30) })).id;
  let b = bboxMm(await client.callOk('measure', { id: main }));
  if (Math.abs(b.min[2] - 10) > 0.01 || Math.abs(b.max[2] - 30) > 0.01) throw new Error('z1 offset not honored: ' + JSON.stringify(b));
  step('z-offset block OK (z=10..30)');
  const t1 = (await client.callOk('block', { x1: mm(20), y1: mm(-10), z1: mm(0), x2: mm(50), y2: mm(10), z2: mm(15) })).id;
  await client.callOk('boolean', { target: main, tool: t1, op: 'unite' });
  const t2 = (await client.callOk('cylinder', { r: mm(4), h: mm(40), pt: [mm(10), mm(0), mm(-5)], vec: [0, 0, 1] })).id;
  await client.callOk('boolean', { target: main, tool: t2, op: 'subtract' });
  b = bboxMm(await client.callOk('measure', { id: main }));
  const want = [50, 40, 30];
  if (b.size.some((v, i) => Math.abs(v - want[i]) > 0.01)) throw new Error('boolean/bbox mismatch: ' + JSON.stringify(b));
  step('union + subtract + bbox OK (50 x 40 x 30 mm)');
  await client.callOk('rename', { name: 'preflight' });
  await client.callOk('camera', { direction: [0.6, 0.7, -0.4], up: [0, 0, 1], position: [mm(25), mm(-80), mm(80)], center: [mm(25), 0, mm(15)], perspective: false, fit: true });
  await capturePng(client, path.join(outDir, 'preflight.png'), 900, 700);
  step('capture -> PNG OK');
  const ics = path.join(outDir, 'preflight.ics');
  for (const f of [ics]) { try { fs.unlinkSync(f); } catch { /* ignore */ } }
  const sv = await client.callOk('save', { path: ics });
  if (!sv.exists || !(sv.bytes > 0)) throw new Error('save failed');
  step(`save OK (${sv.bytes} bytes)`);
  await client.close(allowQuitInstance);
  console.log('PREFLIGHT PASS');
  setTimeout(() => process.exit(0), 500);
} catch (e) {
  console.error('PREFLIGHT FAIL:', e && e.stack || e);
  try { await client.close(allowQuitInstance); } catch { /* ignore */ }
  setTimeout(() => process.exit(1), 500);
}
