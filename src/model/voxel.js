// 体素后端：消费规范化特征 IR，把 base + features 栅格化成体素。
//
// 网格索引：i→x（自左向右），j→y_top（俯视图自上向下），k→z（向上）。
// IR 使用模型坐标（Y 向后）；本后端只在栅格化时换回 j：y_top = dims.Y - Y_model。
// 体素坐标换算只在 mesh 输出时做一次：Y_model = dims.Y - y_top。

import { planFromSpec } from './planner.js';
import { preflightIR } from './ir.js';
import { expandProfile } from './profile.js';

function polygonInside(pts, u, v) {
  let ip = false;
  for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
    const ua = pts[a][0];
    const va = pts[a][1];
    const ub = pts[b][0];
    const vb = pts[b][1];
    if ((va > v) !== (vb > v) && u < ((ub - ua) * (v - va)) / (vb - va) + ua) ip = !ip;
  }
  return ip;
}

function insideLoops(loops, u, v) {
  let n = 0;
  for (const loop of loops || []) if (polygonInside(loop, u, v)) n++;
  return (n % 2) === 1;
}

// 把区间 [a,b] 换算成体素下标范围（体素中心在 (idx+0.5)*step 处）
function cellRange(a, b, n, step) {
  const lo = Math.max(0, Math.ceil(Math.min(a, b) / step - 0.5));
  const hi = Math.min(n - 1, Math.ceil(Math.max(a, b) / step - 0.5) - 1);
  return [lo, hi];
}

export const voxelCapabilities = {
  name: 'voxel',
  check() {
    return { ok: true };
  },
};

// 体素后端入口：ir 为 planFromSpec() 的输出；opts.res / opts.silhouette（baseProfile=silhouette 时的俯视剪影掩膜）。
export function voxelizeIR(ir, opts = {}) {
  const pf = preflightIR(ir, voxelCapabilities);
  if (!pf.ok) throw new Error(`体素后端不支持 ${pf.unsupported.length} 个特征：${pf.unsupported.map((u) => u.id).join(', ')}`);
  const res = opts.res ?? 180;
  const dims = ir.dims;
  const X = dims.X;
  const Y = dims.Y;
  const Z = dims.Z;
  const step = Math.max(X, Y, Z) / res;
  const nx = Math.max(2, Math.round(X / step));
  const ny = Math.max(2, Math.round(Y / step));
  const nz = Math.max(2, Math.round(Z / step));
  const occ = new Uint8Array(nx * ny * nz);
  const idx = (i, j, k) => (k * ny + j) * nx + i;
  const at = (i, j, k) => occ[idx(i, j, k)];
  const set = (i, j, k, v) => { occ[idx(i, j, k)] = v; };
  const setOp = (i, j, k, op) => {
    if (op === 'add') set(i, j, k, 1);
    else if (at(i, j, k)) set(i, j, k, 0);
  };

  // ---------- 1) 底层 ----------
  const base = ir.base;
  const baseTop = base ? Number(base.height) : 0;
  const kBaseTop = baseTop > 0 ? Math.min(nz - 1, Math.round(baseTop / step)) : 0;
  if (base && baseTop > 0) {
    const sil = opts.silhouette;
    const loops = base.contours;
    if (base.profile === 'silhouette' && !sil && !(loops && loops.length)) {
      throw new Error('baseProfile=silhouette 需要俯视剪影（opts.silhouette）或 base.contours');
    }
    for (let k = 0; k < nz; k++) {
      const zc = (k + 0.5) * step;
      if (zc > baseTop) break;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (base.profile === 'rect') {
            set(i, j, k, 1);
          } else if (sil) {
            const u = (i + 0.5) / nx;
            const v = (j + 0.5) / ny;
            const px = Math.min(sil.w - 1, Math.floor(u * sil.w));
            const py = Math.min(sil.h - 1, Math.floor(v * sil.h));
            if (sil.data[py * sil.w + px]) set(i, j, k, 1);
          } else {
            // 无掩膜时用轮廓按奇偶规则填充（Y_model = Y - y_top）
            const x = (i + 0.5) * step;
            const yModel = Y - (j + 0.5) * step;
            if (insideLoops(loops, x, yModel)) set(i, j, k, 1);
          }
        }
      }
    }
  }

  // ---------- 2) 特征 ----------
  for (const f of ir.features) {
    const s = f.shape;
    if (s.type === 'box') {
      const [x0, x1] = [Math.min(s.min[0], s.max[0]), Math.max(s.min[0], s.max[0])];
      const [yM0, yM1] = [Math.min(s.min[1], s.max[1]), Math.max(s.min[1], s.max[1])];
      const [z0, z1] = [Math.min(s.min[2], s.max[2]), Math.max(s.min[2], s.max[2])];
      // 模型 Y → 网格 y_top
      const [j0, j1] = cellRange(Y - yM1, Y - yM0, ny, step);
      const [i0, i1] = cellRange(x0, x1, nx, step);
      const [k0, k1] = cellRange(z0, z1, nz, step);
      for (let k = k0; k <= k1; k++) {
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) setOp(i, j, k, f.op);
        }
      }
    } else if (s.type === 'cylinder') {
      const [p0, p1] = [s.p0, s.p1];
      const r = s.r;
      const same = (a, b) => Math.abs(a - b) < 1e-9;
      if (same(p0[0], p1[0]) && same(p0[1], p1[1])) {
        // Z 向圆柱
        const cx = p0[0];
        const cyTop = Y - p0[1];
        const [z0, z1] = [Math.min(p0[2], p1[2]), Math.max(p0[2], p1[2])];
        const [k0, k1] = cellRange(z0, z1, nz, step);
        for (let k = k0; k <= k1; k++) {
          for (let j = 0; j < ny; j++) {
            for (let i = 0; i < nx; i++) {
              const dx = (i + 0.5) * step - cx;
              const dy = (j + 0.5) * step - cyTop;
              if (dx * dx + dy * dy <= r * r) setOp(i, j, k, f.op);
            }
          }
        }
      } else if (same(p0[1], p1[1]) && same(p0[2], p1[2])) {
        // X 向圆柱
        const cyTop = Y - p0[1];
        const cz = p0[2];
        const [x0, x1] = [Math.min(p0[0], p1[0]), Math.max(p0[0], p1[0])];
        const [i0, i1] = cellRange(x0, x1, nx, step);
        for (let k = 0; k < nz; k++) {
          for (let j = 0; j < ny; j++) {
            for (let i = i0; i <= i1; i++) {
              const dy = (j + 0.5) * step - cyTop;
              const dz = (k + 0.5) * step - cz;
              if (dy * dy + dz * dz <= r * r) setOp(i, j, k, f.op);
            }
          }
        }
      } else if (same(p0[0], p1[0]) && same(p0[2], p1[2])) {
        // Y 向圆柱
        const cx = p0[0];
        const cz = p0[2];
        const [yM0, yM1] = [Math.min(p0[1], p1[1]), Math.max(p0[1], p1[1])];
        const [j0, j1] = cellRange(Y - yM1, Y - yM0, ny, step);
        for (let k = 0; k < nz; k++) {
          for (let j = j0; j <= j1; j++) {
            for (let i = 0; i < nx; i++) {
              const dx = (i + 0.5) * step - cx;
              const dz = (k + 0.5) * step - cz;
              if (dx * dx + dz * dz <= r * r) setOp(i, j, k, f.op);
            }
          }
        }
      } else {
        throw new Error(`特征 ${f.id} 的圆柱不是轴对齐（${JSON.stringify(p0)} → ${JSON.stringify(p1)}）`);
      }
    } else if (s.type === 'prism') {
      const ax = s.axis;
      const pts = expandProfile(s.profile);
      const [a0, a1] = [Math.min(s.range[0], s.range[1]), Math.max(s.range[0], s.range[1])];
      if (ax === 'Z') {
        const [k0, k1] = cellRange(a0, a1, nz, step);
        for (let k = k0; k <= k1; k++) {
          for (let j = 0; j < ny; j++) {
            const yModel = Y - (j + 0.5) * step;
            for (let i = 0; i < nx; i++) {
              if (polygonInside(pts, (i + 0.5) * step, yModel)) setOp(i, j, k, f.op);
            }
          }
        }
      } else if (ax === 'X') {
        // profile 为 [y_model, z]
        const [i0, i1] = cellRange(a0, a1, nx, step);
        for (let k = 0; k < nz; k++) {
          const z = (k + 0.5) * step;
          for (let j = 0; j < ny; j++) {
            const yModel = Y - (j + 0.5) * step;
            for (let i = i0; i <= i1; i++) {
              if (polygonInside(pts, yModel, z)) setOp(i, j, k, f.op);
            }
          }
        }
      } else {
        // axis === 'Y'：profile 为 [x, z]；range 为模型 Y
        const [j0, j1] = cellRange(Y - a1, Y - a0, ny, step);
        for (let k = 0; k < nz; k++) {
          const z = (k + 0.5) * step;
          for (let j = j0; j <= j1; j++) {
            for (let i = 0; i < nx; i++) {
              if (polygonInside(pts, (i + 0.5) * step, z)) setOp(i, j, k, f.op);
            }
          }
        }
      }
    } else {
      throw new Error(`未实现的形状类型 ${s.type}`);
    }
  }

  let filled = 0;
  for (let i = 0; i < occ.length; i++) if (occ[i]) filled++;
  return {
    occ,
    nx,
    ny,
    nz,
    step,
    dims: { X: nx * step, Y: ny * step, Z: nz * step },
    volume: filled * step * step * step,
    kBaseTop,
    ir,
  };
}

// 兼容旧 API：spec + 俯视视图 → 体素（内部先经 planner 生成 IR）。
export function voxelize(spec, topView, opts = {}) {
  const mmPerPx = opts.mmPerPx ?? 1;
  const dims = {
    X: topView.bbox.w * mmPerPx,
    Y: topView.bbox.h * mmPerPx,
    Z: spec.z.total,
  };
  const plan = planFromSpec(spec, { dims, silhouette: topView.silhouette });
  const vox = voxelizeIR(plan.ir, { res: opts.res ?? 180, silhouette: topView.silhouette });
  return { ...vox, spec, topView, planWarnings: plan.warnings };
}
