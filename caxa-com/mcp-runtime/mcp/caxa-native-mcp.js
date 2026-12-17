#!/usr/bin/env node
'use strict';
// caxa-native-mcp: drive a running CAXA 3D through the in-process addin bridge.
//
// Transport : newline-delimited JSON-RPC 2.0 on stdio
// Backend   : \\.\pipe\caxa-dsh-bridge  (line protocol "cmd|arg|..." -> "OK|.." / "ERR|..")

const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { bmpToPng } = require('../lib/png');
const { dxf } = require('../lib/dxf');
const { profileTokens } = require('../lib/pipe');

function bridgePipe() {
  try {
    const f = path.join(os.tmpdir(), 'caxa-dsh-bridge.txt');
    const name = fs.readFileSync(f, 'utf8').trim();
    if (name) return name;
  } catch { /* fall back */ }
  return '\\.\pipe\caxa-dsh-bridge';
}
const CAXA_EXE = process.env.CAXA_EXE || 'D:\\Program Files\\CAXA\\CAXA 3D\\2024\\bin\\ironcad.exe';
const DRAFT_EXE = process.env.CAXA_DRAFT_EXE || 'D:\\Program Files\\CAXA\\CAXA 3D\\2024\\bin\\CAXADraft\\Bin\\CDRAFT_M_IC.exe';

function rawCall(line, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const s = net.connect(bridgePipe());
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
  const retries = opts.retries === undefined ? 6 : opts.retries;
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const raw = await rawCall(line, opts.timeout || 60000);
      if (raw.startsWith('ERR|')) throw new Error(raw.slice(4));
      return raw.startsWith('OK|') ? raw.slice(3) : raw;
    } catch (e) {
      lastErr = e;
      if (e.message !== 'PIPE_MISSING') throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error('CAXA 桥未连接（CAXA 没启动，或插件没加载）: ' + lastErr.message);
}

function caxaRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq IRONCAD.exe'], { windowsHide: true }, (err, out) => {
      resolve(!err && /IRONCAD\.exe/i.test(String(out)));
    });
  });
}

async function killCaxa() {
  const ps = [
    "='SilentlyContinue'",
    "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices; public static class KZ { [DllImport(\"kernel32.dll\")] public static extern IntPtr OpenProcess(uint a, bool b, int p); [DllImport(\"kernel32.dll\")] public static extern bool TerminateProcess(IntPtr h, uint c); }'",
    'Get-Process ironcad | ForEach-Object { $h=[KZ]::OpenProcess(1,$false,$_.Id); if($h -ne [IntPtr]::Zero){ [KZ]::TerminateProcess($h,1) } }',
  ].join('; ');
  await new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true }, () => r()));
}

async function ensureCaxa() {
  if (await caxaRunning()) {
    // wait for the bridge pipe
    for (let i = 0; i < 20; i++) {
      try { await call('ping', { retries: 1 }); return 'already-running'; } catch { await sleep(500); }
    }
    // 进程在但桥不通 → 插件没加载，重启
    await killCaxa();
    for (let i = 0; i < 30 && (await caxaRunning()); i++) await sleep(500);
    await sleep(8000);
  }
  if (!fs.existsSync(CAXA_EXE)) throw new Error('找不到 CAXA: ' + CAXA_EXE);
  execFile(CAXA_EXE, [], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 90; i++) {
    try { await call('ping', { retries: 1 }); return 'launched'; } catch { await sleep(1000); }
  }
  throw new Error('CAXA 启动超时');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TOOLS = [
  {
    name: 'caxa_status',
    description: '查看 CAXA 3D 桥接状态：是否连上、当前打开文档数、场景是否就绪、已创建零件数。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'caxa_launch',
    description: '如果 CAXA 3D 没运行就启动它，并等待插件桥接就绪。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'caxa_new_scene',
    description: '在 CAXA 3D 里新建一个场景文档（不显示窗口），后续建模都在这个场景里。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'caxa_draft',
    description: 'CAXA 2D 图板：把 JSON 实体写成 DXF R12（线/矩形/圆/弧/多段线/文字/标注/剖面线/图框标题栏），可启动 CAXA Draft 打开。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '输出 DXF 绝对路径；省略则写到 caxa-studio/out/' },
        entities: {
          type: 'array',
          items: { type: 'object' },
          description: '实体：{t:"line",a:[x,y],b:[x,y]} / {t:"rect",a:[x1,y1],b:[x2,y2]} / {t:"circle",c:[x,y],r} / {t:"arc",c:[x,y],r,a0,a1} / {t:"polyline",points:[[x,y]..],close} / {t:"text",p:[x,y],s,h,rot,align} / {t:"dim",kind:"linear|aligned|radial|diameter|angular",p1,p2|c,r,offset,angle,text} / {t:"hatch",rings:[[[x,y],..],[孔..]],angle,spacing} / {t:"frame",size:"A3",title:{name,drawingNumber,material,scale}}',
        },
        layer: { type: 'string', description: '默认图层名（默认 OUTLINE）' },
        explodeDims: { type: 'boolean', description: 'true = 标注画成普通线/文字（不写 DIMENSION 实体），兼容性最好' },
        launch: { type: 'boolean', description: '是否启动 CAXA Draft 打开这个 DXF，默认 true' },
      },
      required: ['entities'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_block',
    description: '在场景中创建长方体（两个对角点，单位 mm）。',
    inputSchema: {
      type: 'object',
      properties: {
        x1: { type: 'number' }, y1: { type: 'number' }, z1: { type: 'number' },
        x2: { type: 'number' }, y2: { type: 'number' }, z2: { type: 'number' },
      },
      required: ['x1', 'y1', 'z1', 'x2', 'y2', 'z2'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_cylinder',
    description: '在场景中创建圆柱体（半径、高度、轴上一点、轴向）。',
    inputSchema: {
      type: 'object',
      properties: {
        radius: { type: 'number' }, height: { type: 'number' },
        px: { type: 'number' }, py: { type: 'number' }, pz: { type: 'number' },
        vx: { type: 'number' }, vy: { type: 'number' }, vz: { type: 'number' },
      },
      required: ['radius', 'height', 'px', 'py', 'pz', 'vx', 'vy', 'vz'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_sphere',
    description: '在场景中创建球体（半径、球心）。',
    inputSchema: {
      type: 'object',
      properties: {
        radius: { type: 'number' },
        cx: { type: 'number' }, cy: { type: 'number' }, cz: { type: 'number' },
      },
      required: ['radius', 'cx', 'cy', 'cz'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_save',
    description: '把当前场景保存为 .ics 文件（静默，不弹对话框）。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '绝对路径，例如 C:\\out\\part.ics' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_capture',
    description: '把 CAXA 当前视口截成 PNG（内部走 ExportImage，CAXA 写 BMP，服务端转 PNG）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '输出 PNG 绝对路径' },
        width: { type: 'number' },
        height: { type: 'number' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_holes',
    description: '在已有实体上挖一圈均布通孔：给定分度圆直径、孔数、孔径，一次全部切除。回转体（spin，轴为 Y）用 axis=1。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'number', description: '被挖孔的零件序号，默认 0（第一个）' },
        count: { type: 'number', description: '孔数' },
        bcd: { type: 'number', description: '分度圆直径（mm）' },
        holeDiameter: { type: 'number', description: '孔径（mm）' },
        axis: { type: 'number', description: '孔轴方向：0=Z（默认，block/cyl 挤出的件）、1=Y（spin 回转体）、2=X' },
        z0: { type: 'number', description: '起始高度，默认 -1（保证切穿）' },
        height: { type: 'number', description: '切除体高度，默认 1000' },
      },
      required: ['count', 'bcd', 'holeDiameter'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_boolean',
    description: '两个零件做布尔运算：unite 并、subtract 差、intersect 交。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'number', description: '目标零件序号（保留的那个）' },
        tool: { type: 'number', description: '工具零件序号（被合并/切除的）' },
        op: { type: 'string', enum: ['unite', 'subtract', 'intersect'] },
      },
      required: ['target', 'tool', 'op'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_prism',
    description: '按闭合轮廓沿 Z 拉伸成棱柱。点可以是 [x,y]，也可以是 {arc:[cx,cy,r,a0,a1]} / {circle:[cx,cy,r]} / {move:[x,y]}（度、逆时针）。未闭合时自动补首点。',
    inputSchema: {
      type: 'object',
      properties: {
        points: {
          type: 'array',
          items: {},
          description: '[[x,y],...] 或混入 {arc:[..]}/{circle:[..]}/{move:[..]}；高度 0 时只画草图',
        },
        height: { type: 'number', description: '拉伸高度 mm；传 0 = 只画草图曲线' },
        op: { type: 'number', description: '1=新建 2=切除 3=相交，默认 1' },
        target: { type: 'number', description: 'op=2/3 时的目标零件序号' },
      },
      required: ['points', 'height'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_spin',
    description: '按闭合轮廓（X=半径, Y=高度）绕 Y 轴回转生成回转体；倒角/圆角可直接画进轮廓。点语法同 caxa_prism。',
    inputSchema: {
      type: 'object',
      properties: {
        points: { type: 'array', items: {}, description: '[[r,z],...]，首尾相同（自动补）' },
        angle: { type: 'number', description: '回转角度（弧度），360° 用 6.2831853' },
        op: { type: 'number', description: '1=新建 2=切除 3=相交，默认 1' },
        target: { type: 'number', description: 'op=2/3 时的目标零件序号' },
      },
      required: ['points', 'angle'],
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_measure',
    description: '测量零件的包围盒（实际尺寸），用于核对建模结果。',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'number', description: '零件序号，默认 0' } },
      additionalProperties: false,
    },
  },
  {
    name: 'caxa_verify',
    description: '校验零件尺寸：传期望的包围盒尺寸（X,Y,Z），返回 PASS/FAIL 与各向偏差。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'number', description: '零件序号，默认 0' },
        x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' },
      },
      required: ['x', 'y', 'z'],
      additionalProperties: false,
    },
  },
];

async function capture(outPath, width = 1200, height = 800) {
  // 先尽量缩放到全部可见（没有活动视口时会失败，忽略）
  try { await call('fit', { retries: 1 }); } catch { /* ignore */ }
  const tmp = path.join(os.tmpdir(), 'caxa-capture-' + Date.now() + '.bmp');
  await call(['image', tmp, width, height].join('|'));
  if (!fs.existsSync(tmp)) throw new Error('CAXA 没有生成截图文件');
  const { png, width: w, height: h } = bmpToPng(fs.readFileSync(tmp));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, png);
  try { fs.unlinkSync(tmp); } catch { }
  return { path: outPath, width: w, height: h, bytes: png.length };
}

// 纯点轮廓：若首尾不同则自动补首点（避免 open profile 生成 16³ 伪体）
function closeIfPolygon(points) {
  const pts = (points || []).slice();
  if (!pts.length) return pts;
  const pure = pts.every((p) => Array.isArray(p));
  if (!pure) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  if (a[0] !== b[0] || a[1] !== b[1]) pts.push(a);
  return pts;
}

async function dispatch(name, args) {  switch (name) {
    case 'caxa_status': {
      const running = await caxaRunning();
      if (!running) return JSON.stringify({ caxa: 'not-running', bridge: 'down' });
      try {
        const s = await call('status', { retries: 2 });
        return JSON.stringify({ caxa: 'running', bridge: 'up', detail: s });
      } catch (e) {
        return JSON.stringify({ caxa: 'running', bridge: 'down', error: e.message });
      }
    }
    case 'caxa_launch':
      return JSON.stringify({ result: await ensureCaxa() });
    case 'caxa_new_scene': {
      const r = await call('new_scene|1');
      let d = '';
      try { d = await call('display|0|5'); } catch { /* ignore */ }
      return JSON.stringify({ result: r, display: d });
    }
    case 'caxa_draft': {
      const out = args.path
        ? path.resolve(args.path)
        : path.join(__dirname, '..', '..', 'out', `draft-${Date.now()}.dxf`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const saved = dxf(args.entities || [], out, { explodeDims: !!args.explodeDims, layer: args.layer });
      let launched = false;
      if (args.launch !== false && fs.existsSync(DRAFT_EXE)) {
        spawn(DRAFT_EXE, [out], { detached: true, stdio: 'ignore' }).unref();
        launched = true;
      }
      return JSON.stringify({ path: out, launched, draftExe: DRAFT_EXE, encoding: saved && saved.encoding, entities: saved && saved.entities });
    }
    case 'caxa_block':
      return JSON.stringify({
        result: await call(['block', args.x1, args.y1, args.z1, args.x2, args.y2, args.z2].join('|')),
      });
    case 'caxa_cylinder':
      return JSON.stringify({
        result: await call(['cyl', args.radius, args.height, args.px, args.py, args.pz, args.vx, args.vy, args.vz].join('|')),
      });
    case 'caxa_sphere':
      return JSON.stringify({
        result: await call(['sphere', args.radius, args.cx, args.cy, args.cz].join('|')),
      });
    case 'caxa_holes': {
      const target = args.target === undefined ? 0 : args.target;
      const z0 = args.z0 === undefined ? -1 : args.z0;
      const height = args.height === undefined ? 1000 : args.height;
      const axis = args.axis === undefined ? 0 : args.axis;
      const line = ['holes', target, args.count, args.bcd / 2, args.holeDiameter / 2, z0, height, axis].join('|');
      const out = await call(line);
      return JSON.stringify({ result: out, target, count: args.count, bcd: args.bcd, holeDiameter: args.holeDiameter, axis });
    }
    case 'caxa_boolean': {
      const op = { unite: 1, subtract: 2, intersect: 3 }[args.op];
      if (!op) throw new Error('op 只能是 unite / subtract / intersect');
      const out = await call(['bool', args.target, args.tool, op].join('|'));
      return JSON.stringify({ result: out, target: args.target, tool: args.tool, op: args.op });
    }
    case 'caxa_prism': {
      const pts = profileTokens(closeIfPolygon(args.points, args.height));
      const line = ['prism', pts, args.height, args.op || 1];
      if (args.target !== undefined && args.target >= 0) line.push(args.target);
      return JSON.stringify({ result: await call(line.join('|')) });
    }
    case 'caxa_spin': {
      const pts = profileTokens(closeIfPolygon(args.points));
      const line = ['spin', pts, args.angle, args.op || 1];
      if (args.target !== undefined && args.target >= 0) line.push(args.target);
      return JSON.stringify({ result: await call(line.join('|')) });
    }
    case 'caxa_measure':
      return JSON.stringify({ result: await call(['measure', args.target === undefined ? 0 : args.target].join('|')) });
    case 'caxa_verify':
      return JSON.stringify({ result: await call(['verify', args.target === undefined ? 0 : args.target, args.x, args.y, args.z].join('|')) });
    case 'caxa_save':
      return JSON.stringify({ result: await call(['save', args.path].join('|')) });
    case 'caxa_capture':
      return JSON.stringify(await capture(args.path, args.width || 1200, args.height || 800));
    default:
      throw new Error('unknown tool: ' + name);
  }
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;
  try {
    if (method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'caxa-native', version: '0.1.0' },
      }});
      return;
    }
    if (method === 'notifications/initialized') return;
    if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }
    if (method === 'tools/call') {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      try {
        const out = await dispatch(name, args);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(out) }], isError: false } });
      } catch (e) {
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ERR: ' + e.message }], isError: true } });
      }
      return;
    }
    if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
    if (!isNotification) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
  } catch (e) {
    if (!isNotification) send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e) } });
  }
});

process.stderr.write('caxa-native-mcp started\n');
