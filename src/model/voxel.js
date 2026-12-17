// 体素堆叠：base（俯视剪影或矩形，z 0~baseTop）+ spec 特征逐条加/减。
// 体素索引：i→x（自左向右），j→y_top（俯视图自上向下），k→z（向上）。
// 模型坐标换算只在 mesh 输出时做：Y_model = Y - y_top。
// 所有特征坐标一律用 spec 的"俯视图局部坐标"（y 向下），全工程只有这一套约定。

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

// 把区间 [a,b] 换算成体素下标范围（体素中心在 (idx+0.5)*step 处）
function cellRange(a, b, n, step) {
  const lo = Math.max(0, Math.ceil(Math.min(a, b) / step - 0.5));
  const hi = Math.min(n - 1, Math.ceil(Math.max(a, b) / step - 0.5) - 1);
  return [lo, hi];
}

export function voxelize(spec, topView, opts = {}) {
  const res = opts.res ?? 180;
  const mmPerPx = opts.mmPerPx ?? 1;
  const X = topView.bbox.w * mmPerPx;
  const Y = topView.bbox.h * mmPerPx;
  const Z = spec.z.total;
  const step = Math.max(X, Y, Z) / res;
  const nx = Math.max(2, Math.round(X / step));
  const ny = Math.max(2, Math.round(Y / step));
  const nz = Math.max(2, Math.round(Z / step));
  const occ = new Uint8Array(nx * ny * nz);
  const at = (i, j, k) => occ[(k * ny + j) * nx + i];
  const set = (i, j, k, v) => {
    occ[(k * ny + j) * nx + i] = v;
  };

  // ---------- 1) 底层 ----------
  const sil = topView.silhouette;
  const kBaseTop = Math.min(nz - 1, Math.round(spec.z.baseTop / step));
  for (let k = 0; k < nz; k++) {
    const zc = (k + 0.5) * step;
    if (zc > spec.z.baseTop) break;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (spec.baseProfile === 'rect') {
          set(i, j, k, 1);
        } else {
          const u = (i + 0.5) / nx;
          const v = (j + 0.5) / ny;
          const px = Math.min(sil.w - 1, Math.floor(u * sil.w));
          const py = Math.min(sil.h - 1, Math.floor(v * sil.h));
          if (sil.data[py * sil.w + px]) set(i, j, k, 1);
        }
      }
    }
  }

  // ---------- 2) 特征 ----------
  for (const f of spec.features) {
    switch (f.type) {
      case 'boss':
      case 'bore': {
        const val = f.type === 'boss' ? 1 : 0;
        if (f.axis === 'X' || f.axis === 'Y') {
          const ax = f.axis;
          const line = f.axisLine || {};
          const cy = Number(line.y);
          const cx = Number(line.x);
          const cz = Number(line.z);
          if (![line.y == null ? 0 : cy, line.x == null ? 0 : cx, cz].every(Number.isFinite)) {
            throw new Error(`${f.type} axis=${ax} 需要 axisLine:{${ax === 'X' ? 'y,z' : 'x,z'}}`);
          }
          const r = Number(f.d) / 2 / step;
          const along = ax === 'X' ? f.x : f.y;
          if (!along) throw new Error(`${f.type} 水平圆柱需要 ${ax === 'X' ? 'x' : 'y'} 区间`);
          const a0 = Math.max(0, Math.round(Math.min(along[0], along[1]) / step));
          const a1 = Math.min((ax === 'X' ? nx : ny) - 1, Math.round(Math.max(along[0], along[1]) / step) - 1);
          for (let k = 0; k < nz; k++) {
            const zc = (k + 0.5) * step;
            for (let j = 0; j < ny; j++) {
              const yc = (j + 0.5) * step;
              for (let i = 0; i < nx; i++) {
                if (ax === 'X' && (i < a0 || i > a1)) continue;
                if (ax === 'Y' && (j < a0 || j > a1)) continue;
                const xc = (i + 0.5) * step;
                const d1 = ax === 'X' ? yc - cy : xc - cx;
                const d2 = zc - cz;
                if (d1 * d1 + d2 * d2 > r * r * step * step) continue;
                const cur = at(i, j, k);
                if (cur === val) continue;
                if (!val && !cur) continue;
                set(i, j, k, val);
              }
            }
          }
          break;
        }
        const [x, y] = f.at || [];
        if (!(Number.isFinite(Number(x)) && Number.isFinite(Number(y)))) throw new Error(`${f.type} 需要 at:[x,y]`);
        const rr = Number(f.d) / 2;
        const [z0, z1] = f.z || [0, spec.z.total];
        const [k0, k1] = cellRange(z0, z1, nz, step);
        const ci = Number(x) / step;
        const cj = Number(y) / step;
        const rCells = rr / step;
        for (let k = k0; k <= k1; k++) {
          for (let j = Math.max(0, Math.floor(cj - rCells) - 1); j <= Math.min(ny - 1, Math.ceil(cj + rCells) + 1); j++) {
            for (let i = Math.max(0, Math.floor(ci - rCells) - 1); i <= Math.min(nx - 1, Math.ceil(ci + rCells) + 1); i++) {
              const dx = i + 0.5 - ci;
              const dy = j + 0.5 - cj;
              if (dx * dx + dy * dy > rCells * rCells) continue;
              if (!val && !at(i, j, k)) continue;
              set(i, j, k, val);
            }
          }
        }
        break;
      }
      case 'add_box':
      case 'cut_box': {
        const val = f.type === 'add_box' ? 1 : 0;
        if (!f.x || !f.y || !f.z) throw new Error(`${f.type} 需要 x/y/z 三个区间`);
        const [i0, i1] = cellRange(f.x[0], f.x[1], nx, step);
        const [j0, j1] = cellRange(f.y[0], f.y[1], ny, step);
        const [k0, k1] = cellRange(f.z[0], f.z[1], nz, step);
        for (let k = k0; k <= k1; k++) {
          for (let j = j0; j <= j1; j++) {
            for (let i = i0; i <= i1; i++) {
              if (!val && !at(i, j, k)) continue;
              set(i, j, k, val);
            }
          }
        }
        break;
      }
      case 'add_prism':
      case 'cut_prism': {
        const val = f.type === 'add_prism' ? 1 : 0;
        const ax = f.axis || 'X';
        const pts = f.points || [];
        if (pts.length < 3) throw new Error(`${f.type} 需要至少 3 个 points`);
        const range = f.range || (ax === 'X' ? f.x : ax === 'Y' ? f.y : f.z);
        if (!range) throw new Error(`${f.type} 需要 range（或 x/y/z 区间）`);
        let uMin = Infinity;
        let uMax = -Infinity;
        let vMin = Infinity;
        let vMax = -Infinity;
        for (const [u, v] of pts) {
          if (u < uMin) uMin = u;
          if (u > uMax) uMax = u;
          if (v < vMin) vMin = v;
          if (v > vMax) vMax = v;
        }
        if (ax === 'Z') {
          const [k0, k1] = cellRange(range[0], range[1], nz, step);
          const [i0, i1] = cellRange(uMin, uMax, nx, step);
          const [j0, j1] = cellRange(vMin, vMax, ny, step);
          for (let k = k0; k <= k1; k++) {
            for (let j = j0; j <= j1; j++) {
              const y = (j + 0.5) * step;
              for (let i = i0; i <= i1; i++) {
                if (!polygonInside(pts, (i + 0.5) * step, y)) continue;
                if (!val && !at(i, j, k)) continue;
                set(i, j, k, val);
              }
            }
          }
        } else if (ax === 'X') {
          const [i0, i1] = cellRange(range[0], range[1], nx, step);
          const [j0, j1] = cellRange(uMin, uMax, ny, step);
          const [k0, k1] = cellRange(vMin, vMax, nz, step);
          for (let k = k0; k <= k1; k++) {
            const z = (k + 0.5) * step;
            for (let j = j0; j <= j1; j++) {
              const y = (j + 0.5) * step;
              for (let i = i0; i <= i1; i++) {
                if (!polygonInside(pts, y, z)) continue;
                if (!val && !at(i, j, k)) continue;
                set(i, j, k, val);
              }
            }
          }
        } else {
          // axis === 'Y'：points 为 [x, z]；range 为 y（俯视 y 向下）
          const [j0, j1] = cellRange(range[0], range[1], ny, step);
          const [i0, i1] = cellRange(uMin, uMax, nx, step);
          const [k0, k1] = cellRange(vMin, vMax, nz, step);
          for (let k = k0; k <= k1; k++) {
            const z = (k + 0.5) * step;
            for (let j = j0; j <= j1; j++) {
              for (let i = i0; i <= i1; i++) {
                if (!polygonInside(pts, (i + 0.5) * step, z)) continue;
                if (!val && !at(i, j, k)) continue;
                set(i, j, k, val);
              }
            }
          }
        }
        break;
      }
      case 'cut_slot': {
        const ax = f.axis || 'X';
        const side = f.side || 'min';
        const w = Number(f.width);
        const depth = Number(f.depth);
        const r = w / 2;
        const straight = Math.max(0, depth - r);
        const [z0, z1] = f.z || [0, spec.z.baseTop];
        const [k0, k1] = cellRange(z0, z1, nz, step);
        const maxAlong = (ax === 'X' ? nx : ny) * step;
        const centerAlong = f.center ?? maxAlong / 2;
        for (let k = k0; k <= k1; k++) {
          for (let j = 0; j < ny; j++) {
            const yc = (j + 0.5) * step;
            for (let i = 0; i < nx; i++) {
              if (!at(i, j, k)) continue;
              const xc = (i + 0.5) * step;
              const along = ax === 'X' ? xc : yc;
              const across = ax === 'X' ? yc : xc;
              const d = side === 'min' ? along : maxAlong - along;
              if (d < 0 || d > depth) continue;
              const dt = Math.abs(across - centerAlong);
              const inStraight = d <= straight && dt <= r;
              const inRound = d > straight && (d - straight) ** 2 + dt * dt <= r * r;
              if (inStraight || inRound) set(i, j, k, 0);
            }
          }
        }
        break;
      }
      case 'add_arch': {
        const [x0, x1] = f.x;
        const [y0, y1] = f.y;
        const r = Number(f.r ?? (x1 - x0) / 2);
        const zB = Number(f.zBottom ?? spec.z.baseTop);
        const zS = Number(f.zSpring ?? (Number(f.zTop) - r));
        const cx = (x0 + x1) / 2;
        const [i0, i1] = cellRange(x0, x1, nx, step);
        const [j0, j1] = cellRange(y0, y1, ny, step);
        const [k0, k1] = cellRange(zB, zS + r, nz, step);
        const kSpring = zS / step;
        for (let k = k0; k <= k1; k++) {
          const zc = (k + 0.5) * step;
          for (let j = j0; j <= j1; j++) {
            for (let i = i0; i <= i1; i++) {
              if ((k + 0.5) > kSpring) {
                const dx = (i + 0.5) * step - cx;
                const dz = zc - zS;
                if (dx * dx + dz * dz > r * r) continue;
              }
              set(i, j, k, 1);
            }
          }
        }
        break;
      }
      default:
        throw new Error(`未实现的特征类型 ${f.type}`);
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
    spec,
    topView,
  };
}
