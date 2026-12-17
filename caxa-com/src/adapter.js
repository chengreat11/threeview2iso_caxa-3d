// 2t3 的 CAXA 适配层（本目录独立实现，不改 2t3 主体）。
// 对外方法与 2t3/src/adapters/caxa/index.js 的接口约定一致：
//   connect() / newScene() / applyStep(step) / measure() / save(path) / capture(path) / close()
// 另外提供 buildModel(model, ctx) 直接跑完一次 2t3 建模。
import fs from 'node:fs';
import path from 'node:path';
import { ComClient } from './comClient.js';
import { translateFeature, baseDescriptor, UnsupportedFeatureError } from './recipe.js';
import { bmpToPng } from '../lib/png.js';

export { UnsupportedFeatureError };

function ensureDir(file) {
  const dir = path.dirname(file);
  if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true });
}

function versionedPath(file) {
  if (!fs.existsSync(file)) return file;
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  for (let i = 2; i < 1000; i++) {
    const p = `${base}-v${i}${ext}`;
    if (!fs.existsSync(p)) return p;
  }
  throw new Error('无法生成不冲突的版本文件名');
}

export function createCaxaAdapter(options = {}) {
  const state = {
    connected: false,
    client: null,
    mainId: null,
    history: [],
    options,
    ctx: null,
  };

  async function call(cmd, args = {}, opts = {}) {
    if (!state.client) throw new Error('CAXA 适配器尚未 connect()');
    return state.client.call(cmd, args, opts);
  }

  function setMain(id) {
    state.mainId = id;
  }

  async function applyDescriptor(desc) {
    let toolId;
    if (desc.kind === 'prism') {
      const r = await call('prism', { loops: desc.loops, z0: desc.z0, z1: desc.z1 });
      toolId = r.id;
    } else if (desc.kind === 'cylinder') {
      const r = await call('cylinder', { r: desc.r, h: desc.h, pt: desc.pt, vec: desc.vec });
      toolId = r.id;
    } else if (desc.kind === 'block') {
      const r = await call('block', {
        x1: desc.x0, y1: desc.y0, z1: desc.z0,
        x2: desc.x1, y2: desc.y1, z2: desc.z1,
      });
      toolId = r.id;
    } else if (desc.kind === 'sphere') {
      const r = await call('sphere', { r: desc.r, c: desc.c });
      toolId = r.id;
    } else if (desc.kind === 'spin') {
      const r = await call('spin', { loops: desc.loops, angle: desc.angle });
      toolId = r.id;
    } else {
      throw new Error(`未知描述类型 ${desc.kind}`);
    }

    if (desc.mode === 'new' || !state.mainId) {
      if (desc.mode === 'subtract' && !state.mainId) {
        throw new Error('在还没有主体零件时不能做减料');
      }
      setMain(toolId);
      return { id: state.mainId, created: true };
    }
    if (desc.mode === 'unite' || desc.mode === 'subtract' || desc.mode === 'intersect') {
      await call('boolean', { target: state.mainId, tool: toolId, op: desc.mode });
      return { id: state.mainId, tool: toolId, op: desc.mode };
    }
    throw new Error(`未知操作模式 ${desc.mode}`);
  }

  const adapter = {
    get connected() { return state.connected; },
    get mainId() { return state.mainId; },
    get ctx() { return state.ctx; },

    async connect() {
      if (state.connected) return { already: true };
      state.client = new ComClient({
        exe: options.hostExe,
        debug: options.debug,
      });
      await state.client.start();
      const status = await call('connect', {}, { timeout: options.connectTimeout ?? 120000 });
      state.connected = true;
      return status;
    },

    async newScene(opts = {}) {
      const visible = opts.visible ?? options.visible ?? true;
      const r = await call('newScene', { visible }, { timeout: 120000 });
      state.mainId = null;
      state.history = [];
      return r;
    },

    setContext(ctx = {}) {
      const dims = ctx.dims || state.ctx?.dims;
      state.ctx = {
        ...state.ctx,
        ...ctx,
        ...(dims ? {
          dims,
          X: ctx.X ?? dims.X,
          Y: ctx.Y ?? dims.Y,
          Z: ctx.Z ?? dims.Z,
        } : {}),
      };
      return state.ctx;
    },

    async status() {
      return call('status');
    },

    async applyStep(step, ctx = {}) {
      const f = step && (step.params || step);
      if (!f) throw new Error('applyStep 需要 step');
      if (step.op === 'extrude_profile' || f.type === 'extrude_profile') {
        const base = ctx.base || state.options.base;
        if (!base) throw new Error('applyStep(extrude_profile) 需要 base 描述符（baseDescriptor(...)）');
        const res = await applyDescriptor(base);
        state.history.push({ op: 'extrude_profile', desc: base.desc, ...res });
        return res;
      }
      const merged = { ...state.ctx, ...ctx };
      const desc = translateFeature(f, merged);
      const res = await applyDescriptor(desc);
      const meas = state.mainId ? await call('measure', { id: state.mainId }) : null;
      const item = { op: f.type || step.op, desc: desc.desc || step.desc || '', mode: desc.mode, ...res, measure: meas };
      state.history.push(item);
      return item;
    },

    async measure(id) {
      const target = id || state.mainId;
      if (!target) throw new Error('当前没有零件可测量');
      return call('measure', { id: target });
    },

    async save(file, opts = {}) {
      if (!file) throw new Error('save 需要路径');
      let target = path.resolve(file);
      const overwrite = opts.overwrite ?? false;
      if (fs.existsSync(target) && !overwrite) target = versionedPath(target);
      if (fs.existsSync(target)) fs.rmSync(target); // 主机也会删，这里双保险
      ensureDir(target);
      const r = await call('save', { path: target }, { timeout: 120000 });
      if (!r.exists) throw new Error(`保存失败：${target}`);
      return target;
    },

    async capture(file, opts = {}) {
      if (!file) throw new Error('capture 需要路径');
      let target = path.resolve(file);
      const overwrite = opts.overwrite ?? false;
      if (fs.existsSync(target) && !overwrite) target = versionedPath(target);
      ensureDir(target);
      const bmp = target + '.bmp';
      const width = opts.width ?? 1200;
      const height = opts.height ?? 900;
      await call('capture', { path: bmp, width, height }, { timeout: 120000 });
      if (!fs.existsSync(bmp)) throw new Error(`截图失败：${bmp}`);
      const buf = fs.readFileSync(bmp);
      const png = bmpToPng(buf).png;
      fs.writeFileSync(target, png);
      try { fs.rmSync(bmp); } catch { /* ignore */ }
      return target;
    },

    // 直接按 2t3 model.json + ctx 跑完整模型
    async buildModel(model, ctx = {}) {
      if (!state.connected) await adapter.connect();
      state.ctx = {
        dims: ctx.dims || model.dims,
        X: Number((ctx.dims || model.dims).X),
        Y: Number((ctx.dims || model.dims).Y),
        Z: Number((ctx.dims || model.dims).Z),
        spec: ctx.spec,
      };
      const spec = ctx.spec || {
        name: model.name,
        baseProfile: model.baseProfile,
        z: model.z,
        features: model.features,
      };
      await adapter.newScene({ visible: ctx.visible ?? options.visible ?? true });

      const warnings = [];
      const steps = [];
      const allowPartial = ctx.allowPartial ?? options.allowPartial ?? false;
      const baseTop = Number(spec.z?.baseTop ?? model.z?.baseTop ?? 0);

      if (baseTop > 0) {
        const base = baseDescriptor(spec, state.ctx.dims, ctx.baseContours || options.baseContours);
        await applyDescriptor(base);
        const meas = await call('measure', { id: state.mainId });
        steps.push({ op: 'extrude_profile', desc: base.desc, mode: 'new', measure: meas });
      }

      const features = model.features || [];
      let skipped = 0;
      for (const f of features) {
        try {
          const desc = translateFeature(f, state.ctx);
          await applyDescriptor(desc);
          const meas = await call('measure', { id: state.mainId });
          steps.push({ op: f.type, desc: f.label || '', mode: desc.mode, measure: meas });
          state.history.push({ op: f.type, desc: f.label || '', mode: desc.mode, measure: meas });
        } catch (e) {
          if (e instanceof UnsupportedFeatureError && allowPartial) {
            skipped++;
            warnings.push(`跳过不支持的特征 ${f.type}（${f.label || ''}）：${e.message}`);
            steps.push({ op: f.type, desc: f.label || '', skipped: true, reason: e.message });
            continue;
          }
          throw e;
        }
      }

      const measured = state.mainId ? await call('measure', { id: state.mainId }) : null;
      const tol = ctx.tolerance ?? options.tolerance ?? 1.0;
      let verify = null;
      if (measured) {
        const expBox = ctx.expectedBBox;
        if (expBox) {
          const dMin = measured.min.map((v, i) => v - expBox.min[i]);
          const dMax = measured.max.map((v, i) => v - expBox.max[i]);
          const dSize = measured.size.map((v, i) => v - expBox.size[i]);
          const worst = Math.max(...dMin.map(Math.abs), ...dMax.map(Math.abs));
          const pass = worst <= tol;
          verify = {
            pass: pass && skipped === 0,
            bboxPass: pass,
            reference: '2t3 model.obj tight bbox',
            expected: expBox.size,
            measured: measured.size,
            expectedMin: expBox.min,
            expectedMax: expBox.max,
            measuredMin: measured.min,
            measuredMax: measured.max,
            deviation: dSize,
            worstCornerDeviation: worst,
            tolerance: tol,
            skipped,
          };
        } else {
          const expected = state.ctx.dims;
          const dx = measured.size[0] - expected.X;
          const dy = measured.size[1] - expected.Y;
          const dz = measured.size[2] - expected.Z;
          const pass = Math.abs(dx) <= tol && Math.abs(dy) <= tol && Math.abs(dz) <= tol;
          verify = {
            pass: pass && skipped === 0,
            bboxPass: pass,
            reference: '2t3 view envelope dims（可能比实体紧包围盒大）',
            expected: [expected.X, expected.Y, expected.Z],
            measured: measured.size,
            deviation: [dx, dy, dz],
            tolerance: tol,
            skipped,
          };
        }
      }
      return {
        name: spec.name || model.name,
        units: model.units || 'mm',
        baseTop,
        steps,
        warnings,
        final: measured,
        verify,
      };
    },

    async close(opts = {}) {
      if (!state.client) return;
      const keepApp = opts.keepApp ?? options.keepApp ?? false;
      await state.client.stop({ quit: !keepApp });
      state.client = null;
      state.connected = false;
      state.mainId = null;
    },
  };

  // 兼容 2t3 占位层的导出名
  adapter.create = createCaxaAdapter;
  return adapter;
}

export const CaxaAdapter = { create: createCaxaAdapter };
