#!/usr/bin/env node
// Spec-driven, single-command CAXA 3D builder + verifier.
// Usage: node caxa-kit/run.mjs caxa-kit/specs/<part>.json
import fs from 'node:fs';
import path from 'node:path';
import { createClient, capturePng, bboxMm, checkBbox, guardExistingCaxa, listCaxaPids, mm, WORKSPACE_ROOT } from './lib/client.mjs';

function die(msg) { console.error('ERROR: ' + msg); process.exit(1); }
const specPath = process.argv[2];
const NO_CAPTURES = process.argv.includes('--no-captures');
const DEDICATED = process.argv.includes('--dedicated');
if (!specPath || specPath === '--help' || specPath === '-h') {
  console.log('Usage: node caxa-kit/run.mjs <spec.json> [--no-captures] [--dedicated]\n  --no-captures  skip the spec.captures renders (fast rebuild loop)\n  --dedicated    run in a separate CAXA instance while another CAXA is already open\nSee caxa-kit/README.md and caxa-kit/specs/t-slot-base.json');
  process.exit(specPath ? 0 : 1);
}
const spec = JSON.parse(fs.readFileSync(path.resolve(specPath), 'utf8'));
if (!Array.isArray(spec.steps) || spec.steps.length === 0) die('spec.steps is empty');
if (!spec.out) die('spec.out is required (e.g. "T-slot-base.ics")');
if (!DEDICATED) guardExistingCaxa();
const preexistingPids = DEDICATED ? listCaxaPids() : [];

const requestedIcs = path.isAbsolute(spec.out) ? spec.out : path.join(WORKSPACE_ROOT, spec.out);
const outDir = path.isAbsolute(spec.outDir || '') ? spec.outDir : path.join(WORKSPACE_ROOT, spec.outDir || 'caxa-kit/out/_last');
fs.mkdirSync(outDir, { recursive: true });
const logLines = [];
const log = (...a) => { const s = a.join(' '); console.log(s); logLines.push(s); };
const timings = {};
let phase = 'init';
const mark = (name) => { timings[name] = +((Date.now() - started) / 1000).toFixed(1); };
const started = Date.now();
const finish = (code) => {
  timings.total = +((Date.now() - started) / 1000).toFixed(1);
  try { fs.writeFileSync(path.join(outDir, 'run.log'), logLines.join('\n') + '\nTIMINGS ' + JSON.stringify(timings) + '\n'); } catch { /* ignore */ }
  console.log('TIMINGS', JSON.stringify(timings));
  process.exit(code);
};

function shapeToCall(shape, stepIndex) {
  if (!shape || !shape.type) throw new Error(`step ${stepIndex}: shape.type required (block | cylinder)`);
  if (shape.type === 'block' || shape.type === 'box') {
    const [x1, x2] = shape.x, [y1, y2] = shape.y, [z1, z2] = shape.z;
    for (const [name, a, b] of [['x', x1, x2], ['y', y1, y2], ['z', z1, z2]]) {
      if (![a, b].every(Number.isFinite) || !(b > a)) throw new Error(`step ${stepIndex}: block ${name} range invalid [${a},${b}]`);
    }
    return ['block', { x1: mm(x1), y1: mm(y1), z1: mm(z1), x2: mm(x2), y2: mm(y2), z2: mm(z2) }];
  }
  if (shape.type === 'cylinder') {
    const r = shape.r, h = shape.h, base = shape.base, axis = shape.axis || [0, 0, 1];
    if (!(r > 0) || !(h > 0)) throw new Error(`step ${stepIndex}: cylinder r/h must be > 0`);
    if (!Array.isArray(base) || base.length !== 3 || !Array.isArray(axis) || axis.length !== 3) throw new Error(`step ${stepIndex}: cylinder base/axis must be [x,y,z]`);
    return ['cylinder', { r: mm(r), h: mm(h), pt: base.map(mm), vec: axis }];
  }
  throw new Error(`step ${stepIndex}: unsupported shape.type ${shape.type}`);
}

async function applyCamera(client, cam) {
  const center = (cam.center || [0, 0, 0]).map(mm);
  const position = cam.pos.map(mm);
  await client.callOk('camera', {
    direction: cam.dir, up: cam.up || [0, 0, 1], position, center,
    perspective: false, fit: true,
  });
}

async function capture(client, cam) {
  await applyCamera(client, cam);
  const png = path.join(outDir, cam.name + '.png');
  const [w, h] = cam.size || [1400, 1000];
  await capturePng(client, png, w, h);
  log(`captured ${cam.name}.png`);
}

const client = createClient();
let allowQuitInstance = !DEDICATED; // never kill anything until we know it is our own instance
try {
  // 1) connect + fresh scene
  phase = 'connect';
  const c = await client.callOk('connect', {});
  if (DEDICATED) {
    const ownPid = Number(c.processId);
    log('DEDICATED mode: pre-existing CAXA pids =', JSON.stringify(preexistingPids), '; connected CAXA pid =', ownPid);
    if (preexistingPids.includes(ownPid)) {
      // COM attached to the already-open CAXA: abort without touching it.
      await client.close(false);
      throw new Error(`COM attached to pre-existing CAXA pid ${ownPid}; aborting instead of interfering with the open session. Save/close it manually or retry.`);
    }
    allowQuitInstance = true;
    log('DEDICATED mode: separate CAXA instance confirmed (pid not in pre-existing set)');
  } else {
    log('CAXA pid', c.processId, 'startedByHost', c.startedByHost);
  }
  await client.callOk('newscene', { visible: spec.visible !== false });
  const u = await client.callOk('units', {});
  if (u.modelLengthUnit !== 'Z_METER') throw new Error('unexpected CAXA model unit ' + u.modelLengthUnit);
  mark('connect');

  // 2) build: base first, then union/cut in order
  phase = 'build';
  let mainId = null;
  const tol = spec.tolerance ?? 0.05;
  for (let i = 0; i < spec.steps.length; i++) {
    const step = spec.steps[i];
    const op = String(step.op || '').toLowerCase();
    const [cmd, args] = shapeToCall(step.shape, i);
    if (op === 'base' || (i === 0 && !mainId)) {
      const r = await client.callOk(cmd, args);
      mainId = r.id;
      log(`BASE [${step.note || i}] -> ${mainId}`);
    } else if (op === 'union' || op === 'cut' || op === 'subtract') {
      if (!mainId) throw new Error('no base before step ' + i);
      const r = await client.callOk(cmd, args);
      const toolId = r.id;
      await client.callOk('boolean', { target: mainId, tool: toolId, op: op === 'cut' || op === 'subtract' ? 'subtract' : 'unite' });
      const m = bboxMm(await client.callOk('measure', { id: mainId }));
      log(`${op.toUpperCase()} [${step.note || i}] -> bbox ${m.size.join(' x ')} mm`);
    } else {
      throw new Error(`step ${i}: op must be base | union | cut (got ${step.op})`);
    }
  }
  await client.callOk('smooth', { id: mainId, smooth: spec.smooth ?? 30, maxEdge: spec.maxEdge ?? 0.0005 });
  await client.callOk('regen', { id: mainId });
  await client.callOk('rename', { name: spec.name || 'Part' });
  const finalM = bboxMm(await client.callOk('measure', { id: mainId }));
  log('FINAL bbox mm:', JSON.stringify(finalM));
  if (!spec.expect || !spec.expect.size) throw new Error('spec.expect.size is required for bbox verification');
  const errs = checkBbox(finalM, spec.expect, tol);
  if (errs.length) throw new Error('bbox check failed: ' + errs.join('; '));
  log('BBOX CHECK PASS');
  mark('build');

  // optional STEP export of the in-memory final part
  if (spec.exportStep) {
    const stepPath = path.isAbsolute(spec.exportStep) ? spec.exportStep : path.join(outDir, spec.exportStep.replace(/\.stp$|\.step$/i, ''));
    const st = await client.callOk('exportstep', { id: mainId, path: stepPath });
    log('STEP export ->', stepPath + '.stp', st.bytes ? `(${st.bytes} bytes)` : '');
  }

  // 3) captures
  phase = 'captures';
  if (!NO_CAPTURES) for (const cam of spec.captures || []) await capture(client, cam);
  mark('captures');

  // 4) save + reopen verification
  phase = 'save';
  // If the requested file is currently open in CAXA (Windows lock), fall back
  // to a versioned filename instead of failing at the end of a long build.
  let outIcs = requestedIcs;
  const writable = (p) => {
    if (!fs.existsSync(p)) return true;
    try { const fd = fs.openSync(p, 'r+'); fs.closeSync(fd); return true; } catch { return false; }
  };
  if (!writable(outIcs)) {
    const ext = path.extname(outIcs), base = outIcs.slice(0, -ext.length);
    for (let v = 2; v < 100; v++) {
      const cand = `${base}-v${v}${ext}`;
      if (writable(cand)) { log(`NOTE: ${outIcs} is open/locked in CAXA, saving as ${cand}`); outIcs = cand; break; }
    }
  }
  // CAXA keeps the saved document open, which locks the saved path on Windows.
  // Save to a unique staging file (locked by CAXA) and copy the exact bytes to
  // the deliverable path, so the deliverable itself stays overwritable.
  const stageDir = path.join(outDir, '_stage');
  fs.mkdirSync(stageDir, { recursive: true });
  const stageIcs = path.join(stageDir, path.basename(outIcs, path.extname(outIcs)) + '-' + Date.now() + '.ics');
  const sv = await client.callOk('save', { path: stageIcs });
  if (!sv.exists || !(sv.bytes > 0)) throw new Error('save failed');
  fs.copyFileSync(stageIcs, outIcs);
  const outBytes = fs.statSync(outIcs).size;
  log('SAVED:', outIcs, outBytes, 'bytes');
  mark('save');

  phase = 'verify';
  // Reopen a byte-identical copy so the deliverable itself is never left open
  // (and thus stays overwritable on the next run).
  const verifyDir = path.join(outDir, '_verify');
  fs.mkdirSync(verifyDir, { recursive: true });
  const verifyCopy = path.join(verifyDir, path.basename(outIcs, path.extname(outIcs)) + '-' + Date.now() + '.ics');
  fs.copyFileSync(outIcs, verifyCopy);
  const op = await client.callOk('openscene', { path: verifyCopy });
  const reopenedId = op.id || 'p1';
  const reopened = bboxMm(await client.callOk('measure', { id: reopenedId }));
  log('REOPEN bbox mm:', JSON.stringify(reopened));
  const rerrs = checkBbox(reopened, spec.expect, tol);
  if (rerrs.length) throw new Error('reopen bbox check failed: ' + rerrs.join('; '));
  log('REOPEN CHECK PASS');
  mark('verify');

  // 5) optional half-section cut (in-memory only, never saved)
  if (spec.section) {
    phase = 'section';
    const s = spec.section;
    const axis = s.axis || 'y', keep = s.keep || 'positive', at = s.at ?? 0, m = 5;
    const lo = reopened.min.map((v) => v - m), hi = reopened.max.map((v) => v + m);
    const ai = { x: 0, y: 1, z: 2 }[axis];
    if (ai === undefined) throw new Error('section.axis must be x|y|z');
    const cutLo = [...lo], cutHi = [...hi];
    if (keep === 'positive') cutHi[ai] = at; else cutLo[ai] = at;
    const t = await client.callOk('block', { x1: mm(cutLo[0]), y1: mm(cutLo[1]), z1: mm(cutLo[2]), x2: mm(cutHi[0]), y2: mm(cutHi[1]), z2: mm(cutHi[2]) });
    await client.callOk('boolean', { target: reopenedId, tool: t.id, op: 'subtract' });
    const cam = s.cam || { name: 'section', dir: [0, 1, 0], up: [0, 0, 1], pos: [reopened.min[0] - 300, reopened.min[1] - 500, (reopened.min[2] + reopened.max[2]) / 2], center: [(reopened.min[0] + reopened.max[0]) / 2, 0, (reopened.min[2] + reopened.max[2]) / 2], size: [1600, 900] };
    await capture(client, { ...cam, name: cam.name || 'section' });
    log('section captured (in-memory only; saved file untouched)');
    mark('section');
  }

  await client.close(allowQuitInstance);
  log('ALL OK');
  finish(0);
} catch (e) {
  log('FAILED[' + phase + ']: ' + (e && e.stack || e));
  try { fs.writeFileSync(path.join(outDir, 'run.log'), logLines.join('\n') + '\nTIMINGS ' + JSON.stringify({ ...timings, total: +((Date.now() - started) / 1000).toFixed(1) }) + '\n'); } catch { /* ignore */ }
  try { await client.close(allowQuitInstance); } catch { /* ignore */ }
  setTimeout(() => process.exit(1), 500);
}
