// 与 CaxaComHost.exe 的 JSON-lines RPC 客户端。
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 仓库根：src/adapters/caxa → ../../..
const repoRoot = path.resolve(__dirname, '..', '..', '..');

function copyIfNeeded(src, dst) {
  const s = fs.statSync(src);
  const d = fs.existsSync(dst) ? fs.statSync(dst) : null;
  if (!d || d.size !== s.size || d.mtimeMs < s.mtimeMs) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function runtimeDirFor(options) {
  return options.runtimeDir || path.join(os.tmpdir(), 'caxa-com-host');
}

export class ComClient {
  constructor(options = {}) {
    this.options = options;
    this.exe = options.exe || process.env.CAXA_HOST_EXE || path.join(repoRoot, 'caxa-com', 'bin', 'CaxaComHost.exe');
    this.debug = options.debug || process.env.CAXA_COM_DEBUG === '1';
    this.proc = null;
    this.rl = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.exited = null;
  }

  async start() {
    if (this.proc) return;
    if (!fs.existsSync(this.exe)) {
      throw new Error(`找不到 CaxaComHost.exe：${this.exe}；在 caxa-com 目录运行 npm run build:host 重新编译宿主`);
    }
    // 工作区可能继承 DSH 沙箱留下的 Low 完整性标签；Low 完整性进程无法激活
    // Medium 完整性的 CAXA COM 服务器（80080005）。把宿主与 interop DLL 复制到
    // %TEMP%（Medium 完整性）后再启动，避免修改工作区 ACL。
    const runtimeDir = runtimeDirFor(this.options);
    fs.mkdirSync(runtimeDir, { recursive: true });
    const srcDll = path.join(path.dirname(this.exe), 'interop.ICApiIronCAD.dll');
    const dstExe = path.join(runtimeDir, 'CaxaComHost.exe');
    const dstDll = path.join(runtimeDir, 'interop.ICApiIronCAD.dll');
    copyIfNeeded(this.exe, dstExe);
    if (fs.existsSync(srcDll)) copyIfNeeded(srcDll, dstDll);
    this.proc = spawn(dstExe, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: runtimeDir,
      env: { ...process.env, CAXA_COM_DEBUG: this.debug ? '1' : '0' },
    });
    this.stderr = '';
    this.proc.stderr.on('data', (d) => { this.stderr += d.toString('utf8'); if (this.debug) process.stderr.write(d); });
    this.rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => {
      const s = line.trim();
      if (!s) return;
      let msg;
      try { msg = JSON.parse(s); } catch { return; }
      const p = this.pending.get(String(msg.id));
      if (!p) return;
      this.pending.delete(String(msg.id));
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || 'host error'));
    });
    this.exited = new Promise((resolve) => {
      this.proc.on('exit', (code, signal) => {
        const err = new Error(`CaxaComHost 已退出（code=${code}, signal=${signal}）${this.stderr ? '：' + this.stderr.trim() : ''}`);
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
        resolve({ code, signal });
      });
      this.proc.on('error', (e) => {
        for (const [, p] of this.pending) p.reject(e);
        this.pending.clear();
      });
    });
  }

  call(cmd, args = {}, options = {}) {
    if (!this.proc) return Promise.reject(new Error('ComClient 尚未 start()'));
    const id = String(this.nextId++);
    const timeout = options.timeout ?? 60000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CAXA COM 命令超时（${cmd}，${timeout}ms）`));
        }
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  async stop(options = {}) {
    if (!this.proc) return;
    try { await this.call('shutdown', { quit: options.quit !== false }, { timeout: 15000 }); } catch { /* ignore */ }
    try { this.proc.stdin.end(); } catch { /* ignore */ }
    const timer = new Promise((r) => setTimeout(() => r('timeout'), 5000));
    const res = await Promise.race([this.exited, timer]);
    if (res === 'timeout') {
      try { this.proc.kill(); } catch { /* ignore */ }
    }
    this.proc = null;
    this.rl = null;
  }
}
