// 体素 → 四边形网格（6 个方向的暴露面，按同平面贪心合并成矩形）。
// 顶点坐标即模型坐标：x 向右、y 向后（= Y - y_top）、z 向上，单位跟随 dims。

function mergeRects(W, H, test) {
  const used = new Uint8Array(W * H);
  const rects = [];
  for (let b = 0; b < H; b++) {
    for (let a = 0; a < W; a++) {
      if (used[b * W + a] || !test(a, b)) continue;
      let a1 = a;
      while (a1 + 1 < W && !used[b * W + a1 + 1] && test(a1 + 1, b)) a1++;
      let b1 = b;
      outer: while (b1 + 1 < H) {
        for (let aa = a; aa <= a1; aa++) {
          if (used[(b1 + 1) * W + aa] || !test(aa, b1 + 1)) break outer;
        }
        b1++;
      }
      for (let bb = b; bb <= b1; bb++) for (let aa = a; aa <= a1; aa++) used[bb * W + aa] = 1;
      rects.push({ a0: a, a1, b0: b, b1 });
    }
  }
  return rects;
}

export function voxelToMesh(vox) {
  const { occ, nx, ny, nz, step, dims } = vox;
  const at = (i, j, k) => occ[(k * ny + j) * nx + i];
  const V = (i, j, k) => [i * step, dims.Y - j * step, k * step];
  const quads = [];

  // ±X：平面 a=j, b=k（平面 p 在 x = p*step）
  for (let p = 0; p <= nx; p++) {
    if (p > 0) {
      const plus = (j, k) => at(p - 1, j, k) && (p === nx || !at(p, j, k));
      for (const r of mergeRects(ny, nz, plus)) {
        quads.push({ dir: '+X', v: [V(p, r.a0, r.b0), V(p, r.a0, r.b1 + 1), V(p, r.a1 + 1, r.b1 + 1), V(p, r.a1 + 1, r.b0)] });
      }
    }
    if (p < nx) {
      const minus = (j, k) => at(p, j, k) && (p === 0 || !at(p - 1, j, k));
      for (const r of mergeRects(ny, nz, minus)) {
        quads.push({ dir: '-X', v: [V(p, r.a0, r.b0), V(p, r.a1 + 1, r.b0), V(p, r.a1 + 1, r.b1 + 1), V(p, r.a0, r.b1 + 1)] });
      }
    }
  }
  // ±Y：平面 a=i, b=k
  for (let j = 0; j < ny; j++) {
    const plus = (i, k) => at(i, j, k) && (j === 0 || !at(i, j - 1, k));
    for (const r of mergeRects(nx, nz, plus)) {
      quads.push({ dir: '+Y', v: [V(r.a0, j, r.b0), V(r.a0, j, r.b1 + 1), V(r.a1 + 1, j, r.b1 + 1), V(r.a1 + 1, j, r.b0)] });
    }
    const minus = (i, k) => at(i, j, k) && (j === ny - 1 || !at(i, j + 1, k));
    for (const r of mergeRects(nx, nz, minus)) {
      quads.push({ dir: '-Y', v: [V(r.a0, j + 1, r.b0), V(r.a1 + 1, j + 1, r.b0), V(r.a1 + 1, j + 1, r.b1 + 1), V(r.a0, j + 1, r.b1 + 1)] });
    }
  }
  // ±Z：平面 a=i, b=j
  for (let k = 0; k < nz; k++) {
    const plus = (i, j) => at(i, j, k) && (k === nz - 1 || !at(i, j, k + 1));
    for (const r of mergeRects(nx, ny, plus)) {
      quads.push({ dir: '+Z', v: [V(r.a0, r.b0, k + 1), V(r.a0, r.b1 + 1, k + 1), V(r.a1 + 1, r.b1 + 1, k + 1), V(r.a1 + 1, r.b0, k + 1)] });
    }
    const minus = (i, j) => at(i, j, k) && (k === 0 || !at(i, j, k - 1));
    for (const r of mergeRects(nx, ny, minus)) {
      quads.push({ dir: '-Z', v: [V(r.a0, r.b0, k), V(r.a1 + 1, r.b0, k), V(r.a1 + 1, r.b1 + 1, k), V(r.a0, r.b1 + 1, k)] });
    }
  }
  return { quads, count: quads.length };
}

export function meshToOBJ(quads, name = 'part') {
  const lines = [`# threeview2iso model (units follow dims)`, `o ${name}`];
  let n = 1;
  for (const q of quads) {
    for (const p of q.v) lines.push(`v ${p[0].toFixed(3)} ${p[1].toFixed(3)} ${p[2].toFixed(3)}`);
    lines.push(`f ${n} ${n + 1} ${n + 2} ${n + 3}`);
    n += 4;
  }
  return lines.join('\n') + '\n';
}
