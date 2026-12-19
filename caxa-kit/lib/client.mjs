// Reusable CAXA 3D COM host client.
// Key lesson baked in: the host exe MUST run from a Medium-integrity temp dir,
// not directly from the Low-integrity workspace, and it must be spawned with a
// cwd where `work/bin` is not needed (hostDir itself).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bmpToPng } from './png.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const KIT_ROOT = path.resolve(__dirname, '..');
export const WORKSPACE_ROOT = path.resolve(KIT_ROOT, '..');
const KIT_BIN = path.join(KIT_ROOT, 'bin');
const HOST_DIR = path.join(os.tmpdir(), 'caxa-kit-host');
const HOST_FILES = ['CaxaNativeHost.exe', 'interop.ICApiIronCAD.dll'];

export const U = 0.001; // CAXA model unit = metre, drawings in mm
export const mm = (v) => +(v * U).toFixed(9);
export const toMm = (v) => +(v / U).toFixed(4);

/** Number of running IRONCAD/CAXA processes (used to avoid killing a user's open work). */
export function runningCaxaCount() {
  return listCaxaPids().length;
}

/** PIDs of all running IRONCAD/CAXA processes. */
export function listCaxaPids() {
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process IRONCAD -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) -join ","'], { encoding: 'utf8' });
    return (r.stdout || '').trim().split(/[,\s]+/).map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0);
  } catch { return []; }
}

/** Abort unless no CAXA is running or the caller explicitly opts in. */
export function guardExistingCaxa() {
  if (process.env.CAXA_KIT_ALLOW_RUNNING === '1') return;
  const n = runningCaxaCount();
  if (n > 0) {
    console.error(`检测到已有 ${n} 个 IRONCAD/CAXA 进程在运行。`);
    console.error('为避免结束你正在编辑的 CAXA 工程，请先保存并关闭 CAXA；');
    console.error('或设置 CAXA_KIT_ALLOW_RUNNING=1 让模板接管当前实例（运行结束后会结束该实例）。');
    process.exit(2);
  }
}

function ensureHost() {
  fs.mkdirSync(HOST_DIR, { recursive: true });
  for (const f of HOST_FILES) {
    const src = path.join(KIT_BIN, f);
    const dst = path.join(HOST_DIR, f);
    const s1 = fs.statSync(src);
    const s2 = fs.existsSync(dst) ? fs.statSync(dst) : null;
    if (!s2 || s1.size !== s2.size || s1.mtimeMs > s2.mtimeMs) fs.copyFileSync(src, dst);
  }
}

export function createClient() {
  ensureHost();
  const exe = path.join(HOST_DIR, 'CaxaNativeHost.exe');
  const p = spawn(exe, [], { cwd: HOST_DIR, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const pending = new Map();
  let seq = 0;
  p.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const r = pending.get(msg.id);
      pending.delete(msg.id);
      if (r) r(msg);
    }
  });
  p.stderr.on('data', (d) => process.stderr.write('[caxa-host] ' + d));
  p.on('error', (e) => { for (const r of pending.values()) r({ ok: false, error: 'spawn: ' + e.message }); pending.clear(); });

  const call = (cmd, args = {}, timeout = 300000) => new Promise((resolve) => {
    const id = 'r' + (++seq);
    const t = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: 'timeout ' + cmd }); }, timeout);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    p.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
  });

  const callOk = async (cmd, args = {}) => {
    const r = await call(cmd, args);
    if (!r.ok) throw new Error(`${cmd} failed: ${r.error}`);
    return r.result;
  };

  const close = async (quit = true) => {
    // quit=true: end this automation CAXA instance (force kill, no save prompt).
    // quit=false: leave CAXA running (only useful for interactive debugging).
    try { await call('shutdown', { quit, force: quit }, 15000); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 600));
    try { p.kill(); } catch { /* ignore */ }
  };

  return { p, call, callOk, close };
}

/** Capture through CAXA (writes BMP bytes) and convert to a real PNG. */
export async function capturePng(client, pngPath, width = 1400, height = 1000) {
  const bmpPath = pngPath.replace(/\.png$/i, '.bmp');
  fs.mkdirSync(path.dirname(pngPath), { recursive: true });
  try { fs.unlinkSync(pngPath); } catch { /* ignore */ }
  await client.callOk('capture', { path: bmpPath, width, height });
  const buf = fs.readFileSync(bmpPath);
  const { png } = bmpToPng(buf);
  fs.writeFileSync(pngPath, png);
  try { fs.unlinkSync(bmpPath); } catch { /* ignore */ }
}

/** meters bbox -> mm bbox */
export function bboxMm(m) {
  return {
    min: m.min.map(toMm),
    max: m.max.map(toMm),
    size: m.size.map(toMm),
  };
}

export function checkBbox(actualMm, expect, tol = 0.05) {
  const errors = [];
  const cmp = (label, got, want) => {
    if (want === undefined) return;
    if (Math.abs(got - want) > tol) errors.push(`${label}: got ${got}, want ${want} (±${tol})`);
  };
  if (expect.size) expect.size.forEach((v, i) => cmp('size[' + i + ']', actualMm.size[i], v));
  if (expect.min) expect.min.forEach((v, i) => cmp('min[' + i + ']', actualMm.min[i], v));
  if (expect.max) expect.max.forEach((v, i) => cmp('max[' + i + ']', actualMm.max[i], v));
  return errors;
}
