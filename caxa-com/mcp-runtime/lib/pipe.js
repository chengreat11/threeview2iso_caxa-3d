'use strict';
// 裸管道客户端：直接对 CAXA 进程内桥发一行命令，返回 OK 后的文本。
// 供 CLI / 测试脚本复用；MCP 服务内部有自己的一份（避免循环依赖）。
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function pipeName() {
  try {
    const f = path.join(os.tmpdir(), 'caxa-dsh-bridge.txt');
    const name = fs.readFileSync(f, 'utf8').trim();
    if (name) return name;
  } catch { /* fall back */ }
  return '\\\\.\\pipe\\caxa-dsh-bridge';
}

function rawCall(line, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const s = net.connect(pipeName());
    let buf = '';
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      s.destroy();
      err ? reject(err) : resolve(val);
    };
    s.on('connect', () => s.write(line + '\n'));
    s.on('data', (d) => {
      buf += d.toString('utf8');
      const i = buf.indexOf('\n');
      if (i >= 0) finish(null, buf.slice(0, i).replace(/\r$/, ''));
    });
    s.on('error', (e) => finish(new Error(e.code === 'ENOENT' ? 'PIPE_MISSING' : e.message)));
    s.on('close', () => { if (!done) finish(new Error('PIPE_MISSING')); });
    s.setTimeout(timeout, () => finish(new Error('timeout')));
  });
}

async function call(line, opts = {}) {
  const retries = opts.retries === undefined ? 4 : opts.retries;
  let last;
  for (let i = 0; i < retries; i++) {
    try {
      const raw = await rawCall(line, opts.timeout || 60000);
      if (raw.startsWith('ERR|')) throw new Error(raw.slice(4));
      return raw.startsWith('OK|') ? raw.slice(3) : raw;
    } catch (e) {
      last = e;
      if (e.message !== 'PIPE_MISSING') throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error('CAXA 桥未连接: ' + last.message);
}

// 轮廓点 -> 桥接器的 token 串
// 支持 [x,y] / "a:cx,cy,r,a0,a1" / "c:cx,cy,r" / "m:x,y" / {arc:[...]} / {circle:[...]} / {move:[...]}
function profileTokens(points) {
  return (points || []).map((p) => {
    if (typeof p === 'string') {
      if (/^[acm]:/.test(p)) return p;
      return p;
    }
    if (Array.isArray(p)) return p[0] + ',' + p[1];
    if (p && typeof p === 'object') {
      if (p.arc) return 'a:' + p.arc.join(',');
      if (p.circle) return 'c:' + p.circle.join(',');
      if (p.move) return 'm:' + p.move.join(',');
    }
    throw new Error('无法解析的轮廓点: ' + JSON.stringify(p));
  }).join(';');
}

module.exports = { call, rawCall, pipeName, profileTokens };
