// CAXA 3D COM 适配层（主库真实实现）。
//
// 上层只调用：
//   const caxa = createCaxaAdapter({ visible: true });
//   await caxa.connect();
//   await caxa.newScene();
//   await caxa.buildModel(model, ctx);   // 或逐步 applyStep(...)
//   await caxa.save('out/part.ics');
//   await caxa.capture('out/iso.png');
//   await caxa.close();
//
// 建模以规范化特征 IR 为输入（见 src/model/ir.js）；启动前可用 preflightModel() 预检能力。
import fs from 'node:fs';
import path from 'node:path';
import { ComClient } from './comClient.js';
import { caxaCapabilities } from './capabilities.js';
import {
  translateIRFeature,
  translateFeature,
  baseDescriptor,
  UnsupportedFeatureError,
  UnsupportedFeaturesError,
} from './recipe.js';
import { bmpToPng } from './png.js';
import { planFromSpec } from '../../model/planner.js';
import { preflightIR } from '../../model/ir.js';

export {
  caxaCapabilities,
  translateIRFeature,
  translateFeature,
  baseDescriptor,
  UnsupportedFeatureError,
  UnsupportedFeaturesError,
};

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

// 解析模型 IR：优先 model.ir / ctx.ir；否则用 spec + dims 现场规划。
export function resolveModelIR(model, ctx = {}) {
  if (ctx.ir) return ctx.ir;
  if (model?.ir) return model.ir;
  const dims = ctx.dims || model?.dims;
  if (!dims) throw new Error('缺少 dims：无法从 spec 规划 IR');
  const spec = ctx.spec || {
    name: model?.name,
    units: model?.units,
    baseProfile: model?.baseProfile,
    z: model?.z,
    features: model?.features || [],
  };
  return planFromSpec(spec, {
    dims,
    baseContours: ctx.baseContours,
    silhouette: ctx.silhouette,
    outlineEpsilonPx: ctx.outlineEpsilonPx,
  }).ir;
}

// 启动 CAXA 之前的纯计算预检：返回 { ir, preflight }。
export function preflightModel(model, ctx = {}) {
  const ir = resolveModelIR(model, ctx);
  return { ir, preflight: preflightIR(ir, caxaCapabilities) };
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
    get capabilities() { return caxaCapabilities; },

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
      // 新路径：IR 特征（带 shape + op）；旧路径：spec 特征（带 type），走 planner 换算一次
      const desc = f.shape && f.op
        ? translateIRFeature(f)
        : translateFeature(f, merged);
      const res = await applyDescriptor(desc);
      const meas = state.mainId ? await call('measure', { id: state.mainId }) : null;
      const item = { op: f.sourceType || f.type || step.op, desc: desc.desc || step.desc || '', mode: desc.mode, ...res, measure: meas };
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
      if (fs.existsSync(target)) fs.rmSync(target);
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

    // 按 IR 跑完整模型（base + features），每步回读包围盒，最终与 expectedBBox/dims 校验。
    async buildModel(model, ctx = {}) {
      if (!state.connected) await adapter.connect();
      const dims = ctx.dims || model.dims;
      state.ctx = {
        dims,
        X: Number(dims.X),
        Y: Number(dims.Y),
        Z: Number(dims.Z),
        spec: ctx.spec,
      };
      const ir = resolveModelIR(model, { ...ctx, dims });
      const preflight = preflightIR(ir, caxaCapabilities);
      const allowPartial = ctx.allowPartial ?? options.allowPartial ?? false;
      if (!preflight.ok && !allowPartial) throw new UnsupportedFeaturesError(preflight.unsupported);

      await adapter.newScene({ visible: ctx.visible ?? options.visible ?? true });

      const warnings = [];
      const steps = [];
      const baseTop = Number(ir.base?.height ?? 0);

      if (baseTop > 0) {
        const base = baseDescriptor(ir.base, dims);
        await applyDescriptor(base);
        const meas = await call('measure', { id: state.mainId });
        steps.push({ op: 'extrude_profile', desc: base.desc, mode: 'new', measure: meas });
      }

      let skipped = 0;
      for (const f of ir.features) {
        try {
          const desc = translateIRFeature(f);
          await applyDescriptor(desc);
          const meas = await call('measure', { id: state.mainId });
          const item = { id: f.id, op: f.sourceType || f.shape.type, desc: f.label || desc.desc || '', mode: desc.mode, measure: meas };
          steps.push(item);
          state.history.push(item);
        } catch (e) {
          if (e instanceof UnsupportedFeatureError && allowPartial) {
            skipped++;
            warnings.push(`跳过不支持的特征 ${f.id} ${f.sourceType || f.shape.type}（${f.label || ''}）：${e.message}`);
            steps.push({ id: f.id, op: f.sourceType || f.shape.type, desc: f.label || '', skipped: true, reason: e.message });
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
        name: ir.name || model.name,
        units: ir.units || model.units || 'mm',
        baseTop,
        irVersion: ir.irVersion,
        preflight,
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

  adapter.create = createCaxaAdapter;
  return adapter;
}

export const CaxaAdapter = { create: createCaxaAdapter };
