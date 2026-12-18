// spec 参数化：命名的数值参数 + 安全表达式求值（不使用 eval / Function）。
//
// 示例：
//   "params": { "L": 150, "W": 75, "wall": 18, "holeD": 8, "xEnd": "L - wall" },
//   "features": [
//     { "type": "add_box", "x": [0, "L"], "y": [0, "W"], "z": [0, 100] },
//     { "type": "bore", "at": ["wall/2", "W/2"], "d": "holeD", "z": [0, "H"] }
//   ]
//
// 表达式支持 + - * / % ^、括号、参数引用，以及常用函数：
//   sqrt, abs, min, max, round, floor, ceil, sin, cos, tan, asin, acos, atan, atan2,
//   pow, ln, log10, exp；常量 pi、e（三角函数用弧度）。
// 参数之间可以互相引用（自动按依赖求值，检测循环依赖）。
// 只有数值字段会被解析；label / note / name / units / type / axis 等原样保留。

export class ParamError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ParamError';
  }
}

function tokenize(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[0-9.]/.test(expr[j])) j++;
      if (expr[j] === 'e' || expr[j] === 'E') {
        const k = j + 1;
        if (/[+-]/.test(expr[k] || '') && /[0-9]/.test(expr[k + 1] || '')) {
          j = k + 2;
          while (j < expr.length && /[0-9]/.test(expr[j])) j++;
        }
      }
      const text = expr.slice(i, j);
      const num = Number(text);
      if (!Number.isFinite(num)) throw new ParamError(`表达式里的数字非法："${text}"`);
      tokens.push({ type: 'num', value: num });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j])) j++;
      tokens.push({ type: 'ident', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === '*' && expr[i + 1] === '*') {
      tokens.push({ type: 'op', value: '^' });
      i += 2;
      continue;
    }
    if ('+-*/%^(),'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new ParamError(`表达式含非法字符 "${ch}"：${expr}`);
  }
  return tokens;
}

const FUNCTIONS = {
  sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max,
  round: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
  pow: Math.pow, ln: Math.log, log10: Math.log10, exp: Math.exp,
};
const CONSTANTS = { pi: Math.PI, e: Math.E };
const ARITY = {
  min: [2, 8], max: [2, 8], atan2: [2, 2], pow: [2, 2],
  sqrt: [1, 1], abs: [1, 1], round: [1, 1], floor: [1, 1], ceil: [1, 1],
  sin: [1, 1], cos: [1, 1], tan: [1, 1], asin: [1, 1], acos: [1, 1], atan: [1, 1],
  ln: [1, 1], log10: [1, 1], exp: [1, 1],
};

// 表达式求值。getVar(name) 返回参数值（未知名称抛错）。
export function evaluateExpression(expr, getVar) {
  const tokens = tokenize(String(expr));
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  const expectOp = (op) => {
    const t = take();
    if (!t || t.type !== 'op' || t.value !== op) throw new ParamError(`表达式缺少 "${op}"：${expr}`);
  };
  const isOp = (op) => {
    const t = peek();
    return t && t.type === 'op' && t.value === op;
  };

  function parseAdditive() {
    let v = parseMultiplicative();
    while (isOp('+') || isOp('-')) {
      const op = take().value;
      const r = parseMultiplicative();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function parseMultiplicative() {
    let v = parseUnary();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = take().value;
      const r = parseUnary();
      if ((op === '/' || op === '%') && r === 0) throw new ParamError(`表达式除以零：${expr}`);
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  }
  function parseUnary() {
    if (isOp('+')) { take(); return parseUnary(); }
    if (isOp('-')) { take(); return -parseUnary(); }
    return parsePower();
  }
  function parsePower() {
    const base = parsePrimary();
    if (isOp('^')) {
      take();
      const exp = parseUnary(); // 右结合
      return Math.pow(base, exp);
    }
    return base;
  }
  function parsePrimary() {
    const t = take();
    if (!t) throw new ParamError(`表达式不完整：${expr}`);
    if (t.type === 'num') return t.value;
    if (t.type === 'ident') {
      if (isOp('(')) {
        take();
        const args = [];
        if (!isOp(')')) {
          args.push(parseAdditive());
          while (isOp(',')) {
            take();
            args.push(parseAdditive());
          }
        }
        expectOp(')');
        const fn = FUNCTIONS[t.value];
        if (!fn) throw new ParamError(`未知函数 "${t.value}"：${expr}`);
        const [lo, hi] = ARITY[t.value] || [1, 8];
        if (args.length < lo || args.length > hi) {
          throw new ParamError(`函数 ${t.value} 参数个数不对（收到 ${args.length}）：${expr}`);
        }
        return fn(...args);
      }
      const val = typeof getVar === 'function' ? getVar(t.value) : undefined;
      if (val !== undefined) return Number(val);
      if (t.value in CONSTANTS) return CONSTANTS[t.value];
      throw new ParamError(`未知参数 "${t.value}"：${expr}`);
    }
    if (t.type === 'op' && t.value === '(') {
      const v = parseAdditive();
      expectOp(')');
      return v;
    }
    throw new ParamError(`表达式语法错误：${expr}`);
  }

  const value = parseAdditive();
  if (pos < tokens.length) throw new ParamError(`表达式多余内容：${expr}`);
  if (!Number.isFinite(value)) throw new ParamError(`表达式结果不是有限数字：${expr}`);
  return value;
}

// 解析 params 对象（允许参数之间互相引用）。
export function resolveParams(params = {}) {
  if (params == null) return {};
  if (typeof params !== 'object' || Array.isArray(params)) throw new ParamError('spec.params 必须是对象');
  const cache = new Map();
  const resolving = [];
  const resolveName = (name) => {
    if (cache.has(name)) return cache.get(name);
    if (!(name in params)) throw new ParamError(`未知参数 "${name}"`);
    if (resolving.includes(name)) {
      throw new ParamError(`参数循环依赖：${[...resolving, name].join(' -> ')}`);
    }
    resolving.push(name);
    const raw = params[name];
    let value;
    if (typeof raw === 'number') value = raw;
    else if (typeof raw === 'string') value = evaluateExpression(raw, resolveName);
    else throw new ParamError(`参数 ${name} 必须是数字或表达式字符串`);
    if (!Number.isFinite(value)) throw new ParamError(`参数 ${name} 不是有限数字`);
    resolving.pop();
    cache.set(name, value);
    return value;
  };
  for (const name of Object.keys(params)) resolveName(name);
  return Object.fromEntries(cache);
}

function resolveValue(value, getVar, where) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ParamError(`${where} 不是有限数字`);
    return value;
  }
  if (typeof value === 'string') {
    try {
      return evaluateExpression(value, getVar);
    } catch (e) {
      throw new ParamError(`${where}：${e.message}`);
    }
  }
  if (Array.isArray(value)) return value.map((v, i) => resolveValue(v, getVar, `${where}[${i}]`));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveValue(v, getVar, `${where}.${k}`);
    return out;
  }
  return value;
}

const NUMERIC_KEYS = [
  'x', 'y', 'z', 'range', 'at', 'd', 'r', 'width', 'depth', 'center',
  'zBottom', 'zSpring', 'zTop', 'points', 'profile', 'axisLine',
];

function resolveFeature(f, getVar, index) {
  if (!f || typeof f !== 'object') return f;
  const out = { ...f };
  for (const key of NUMERIC_KEYS) {
    if (key in f) out[key] = resolveValue(f[key], getVar, `features[${index}].${key}`);
  }
  return out;
}

// 解析整个 spec：先解析 params，再把数值字段里的表达式替换成数字。
// 返回 { params, spec }（spec 不含 params 字段，其余字段保持原样）。
export function resolveSpecParameters(raw) {
  if (!raw || typeof raw !== 'object') return { params: {}, spec: raw };
  const params = resolveParams(raw.params || {});
  const getVar = (name) => {
    if (name in params) return params[name];
    throw new ParamError(`未知参数 "${name}"`);
  };
  const spec = { ...raw };
  delete spec.params;
  if (spec.z && typeof spec.z === 'object') {
    const z = { ...spec.z };
    for (const key of Object.keys(z)) {
      if (key === 'baseTop' || key === 'total') z[key] = resolveValue(z[key], getVar, `z.${key}`);
    }
    spec.z = z;
  }
  if (Array.isArray(spec.features)) {
    spec.features = spec.features.map((f, i) => resolveFeature(f, getVar, i));
  }
  return { params, spec };
}
