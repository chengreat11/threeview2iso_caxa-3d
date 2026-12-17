'use strict';
// DXF R12 制图引擎（CAXA Draft / AutoCAD 均可打开）
//
// 能力：
//   - 图层 / 线型（CONTINUOUS、DASHED、CENTER、HIDDEN）/ 颜色
//   - 实体：线、圆、弧、多段线（含 arc 段）、实心三角、文字（可对齐/旋转）
//   - 标注：线性(水平/垂直)、对齐、半径、直径、角度、倒角/螺纹可选 —— 真实 DIMENSION 实体（带 *D 块）
//   - 剖面线：任意多边形（可多环，带孔）按角度+间距填线
//   - 图框 + 标题栏（A0~A4，GB 简化版），可填名称/图号/材料/比例/签名
//
// 文字编码：DXF R12 为 ANSI(GBK)$DWGCODEPAGE=ANSI_936；含中文时用 PowerShell 转 GBK 落盘。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const D2R = Math.PI / 180;

// ---------------------------------------------------------------- 几何工具 --
function ang(p1, p2) { return Math.atan2(p2[1] - p1[1], p2[0] - p1[0]); }
function add(p, dx, dy) { return [p[0] + dx, p[1] + dy]; }
function pol(p, len, a) { return [p[0] + len * Math.cos(a), p[1] + len * Math.sin(a)]; }

// 用一条射线切割多边形环（th 为直线方向，返回与各环的交点参数 t）
function ringHits(ring, origin, dir) {
  const ts = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const den = dir[0] * ey - dir[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const dx = a[0] - origin[0], dy = a[1] - origin[1];
    const t = (dx * ey - dy * ex) / den;          // 沿 dir 的参数
    const u = (dx * dir[1] - dy * dir[0]) / den;  // 沿边的参数
    if (u >= 0 && u <= 1) ts.push(t);
  }
  return ts.sort((p, q) => p - q);
}

// 多边形面积（供剖面线边界、面积统计）
function ringArea(ring) {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0]; if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0]; if (p[1] > y1) y1 = p[1];
  }
  return { x0, y0, x1, y1 };
}

// ---------------------------------------------------------------- 文字编码 --
// DXF R12 用 ANSI 代码页（中文 = GBK/936）。Node 只有 GBK 解码器，
// 这里用 TextDecoder('gbk') 反查生成「字符 -> 双字节」表，纯 JS、无依赖。
let gbkMap = null;
function gbkTable() {
  if (gbkMap) return gbkMap;
  gbkMap = new Map();
  let dec;
  try { dec = new TextDecoder('gbk'); } catch { return gbkMap; }
  const buf = Buffer.alloc(2);
  for (let b1 = 0x81; b1 <= 0xFE; b1++) {
    for (let b2 = 0x40; b2 <= 0xFE; b2++) {
      if (b2 === 0x7F) continue;
      buf[0] = b1; buf[1] = b2;
      const s = dec.decode(buf, { stream: false });
      if (s.length === 1 && s !== '\uFFFD' && !gbkMap.has(s)) gbkMap.set(s, [b1, b2]);
    }
  }
  return gbkMap;
}

function encodeGbk(str) {
  const map = gbkTable();
  const out = [];
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else {
      const b = map.get(ch);
      if (b) out.push(b[0], b[1]);
      else out.push(0x3F); // '?'
    }
  }
  return Buffer.from(out);
}

function hasCJK(s) { return /[^\x00-\x7F]/.test(s); }

function writeEncoded(file, text) {
  if (!hasCJK(text)) {
    fs.writeFileSync(file, text, 'latin1');
    return 'ascii';
  }
  fs.writeFileSync(file, encodeGbk(text));
  return 'gbk';
}

// ---------------------------------------------------------------- 绘图对象 --
class Drawing {
  constructor(opts = {}) {
    this.ents = [];          // {layer, ...} 实体描述
    this.blocks = [];        // {name, layer, ents}
    this.explodeDims = !!opts.explodeDims;  // true = 标注画成普通几何（无 DIMENSION 实体）
    this.layers = new Map(); // name -> {color, ltype, lw}
    this.styles = new Map();
    this.linetypes = new Set(['CONTINUOUS', 'DASHED', 'CENTER', 'HIDDEN', 'PHANTOM']);
    this.ext = null;
    this.dimScale = opts.dimScale || 1;
    this.textH = opts.textH || 3.5;
    this.dimCount = 0;
    // 默认层
    this.layer('0', { color: 7 });
    this.layer('OUTLINE', { color: 7, lw: 0.5 });
    this.layer('THIN', { color: 3, lw: 0.25 });
    this.layer('CENTER', { color: 1, ltype: 'CENTER', lw: 0.25 });
    this.layer('HIDDEN', { color: 2, ltype: 'HIDDEN', lw: 0.35 });
    this.layer('DIM', { color: 4, lw: 0.25 });
    this.layer('TEXT', { color: 7, lw: 0.25 });
    this.layer('HATCH', { color: 8, lw: 0.18 });
    this.layer('FRAME', { color: 7, lw: 0.7 });
    // CAXA Draft 自带字体：ACADTXT.SHX / CXGDT.shx / Caxaeb.ttf（含中文）
    this.font = opts.font || 'ACADTXT.SHX';
    this.bigFont = opts.bigFont || '';
    this.style('HZ', { font: this.font, big: this.bigFont });
  }

  layer(name, o = {}) {
    const prev = this.layers.get(name) || {};
    this.layers.set(name, { color: 7, ltype: 'CONTINUOUS', lw: 0.25, ...prev, ...o });
    if (o.ltype) this.linetypes.add(o.ltype);
    return this;
  }

  style(name, o = {}) {
    this.styles.set(name, { font: this.font || 'ACADTXT.SHX', big: this.bigFont || '', ...o });
    return this;
  }

  // ---- 基础图元 ----
  line(a, b, layer = 'OUTLINE') {
    this.ents.push({ k: 'line', a, b, layer }); this._grow(a); this._grow(b); return this;
  }

  circle(c, r, layer = 'OUTLINE') {
    this.ents.push({ k: 'circle', c, r, layer }); this._grow(c, r); return this;
  }

  arc(c, r, a0, a1, layer = 'OUTLINE') {
    this.ents.push({ k: 'arc', c, r, a0, a1, layer });
    for (const a of [a0, a1]) this._grow(pol(c, r, a * D2R));
    this._grow(c, r); return this;
  }

  // pts: [[x,y],...]；seg 可为 {arc:[x,y,r,a0,a1]}（度）表示弧段
  polyline(pts, o = {}) {
    this.ents.push({
      k: 'pl', pts: pts.map((p) => (Array.isArray(p) ? { p } : p)),
      close: !!o.close, layer: o.layer || 'OUTLINE', width: o.width || 0,
    });
    for (const s of pts) {
      if (Array.isArray(s)) this._grow(s);
      else if (s.arc) { this._grow(pol([s.arc[0], s.arc[1]], s.arc[2], s.arc[3] * D2R)); this._grow(pol([s.arc[0], s.arc[1]], s.arc[2], s.arc[4] * D2R)); }
    }
    return this;
  }

  rect(a, b, layer = 'OUTLINE') {
    return this.polyline([[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]], { close: true, layer });
  }

  solid(pts, layer = 'OUTLINE') {
    this.ents.push({ k: 'solid', pts, layer }); for (const p of pts) this._grow(p); return this;
  }

  text(p, s, o = {}) {
    const h = o.h || this.textH;
    this.ents.push({ k: 'text', p, s, h, rot: o.rot || 0, align: o.align || 'ml', layer: o.layer || 'TEXT', style: o.style || 'HZ' });
    this._grow(p); this._grow(add(p, Math.cos((o.rot || 0) * D2R) * h * s.length * 0.7, h));
    return this;
  }

  // ---- 标注 ----
  // 线性标注：p1,p2 为被测两点；offset 为尺寸线偏移（正=法向正侧）
  dimLinear(p1, p2, o = {}) {
    const dir = o.dir || 'h';                       // 'h' 水平 / 'v' 垂直
    const off = o.offset === undefined ? 12 : o.offset;
    const ext = o.ext === undefined ? 2.5 : o.ext;  // 尺寸界线超出量
    const gap = o.gap === undefined ? 1 : o.gap;    // 尺寸界线起点留空
    let A, B, rot;
    if (dir === 'h') { A = [p1[0], Math.min(p1[1], p2[1]) + off]; B = [p2[0], A[1]]; rot = 0; }
    else { A = [Math.min(p1[0], p2[0]) + off, p1[1]]; B = [A[0], p2[1]]; rot = 90; }
    // 尺寸界线：从被测点沿到尺寸线的方向，留 gap 起、超出 ext
    const a1 = ang(p1, A), a2 = ang(p2, B);
    const len1 = Math.hypot(A[0] - p1[0], A[1] - p1[1]) + ext;
    const len2 = Math.hypot(B[0] - p2[0], B[1] - p2[1]) + ext;
    const geom = [
      [pol(p1, gap, a1), pol(p1, len1, a1)],
      [pol(p2, gap, a2), pol(p2, len2, a2)],
    ];
    const text = o.text === undefined ? String(Math.round(Math.hypot(B[0] - A[0], B[1] - A[1]) * 100) / 100) : o.text;
    this._dimBlock({ kind: 'linear', A, B, rot, text, geom, height: o.h || this.textH, layer: o.layer || 'DIM', style: o.style || 'HZ' });
    return this;
  }

  dimAligned(p1, p2, o = {}) {
    const off = o.offset === undefined ? 12 : o.offset;
    const a = ang(p1, p2), nx = -Math.sin(a), ny = Math.cos(a);
    const A = [p1[0] + nx * off, p1[1] + ny * off];
    const B = [p2[0] + nx * off, p2[1] + ny * off];
    const gap = o.gap === undefined ? 1 : o.gap, ext = o.ext === undefined ? 2.5 : o.ext;
    const len1 = Math.hypot(A[0] - p1[0], A[1] - p1[1]) + ext;
    const len2 = Math.hypot(B[0] - p2[0], B[1] - p2[1]) + ext;
    const geom = [
      [pol(p1, gap, ang(p1, A)), pol(p1, len1, ang(p1, A))],
      [pol(p2, gap, ang(p2, B)), pol(p2, len2, ang(p2, B))],
    ];
    const text = o.text === undefined ? String(Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * 100) / 100) : o.text;
    this._dimBlock({ kind: 'aligned', A, B, rot: a / D2R, text, geom, height: o.h || this.textH, layer: o.layer || 'DIM', style: o.style || 'HZ' });
    return this;
  }

  // 半径 / 直径：引线（带水平肩）+ 文字，箭头落在圆周上
  dimRadial(c, r, o = {}) {
    const a = (o.angle === undefined ? 45 : o.angle) * D2R;
    const leader = o.leader === undefined ? 12 : o.leader;
    const shoulder = o.shoulder === undefined ? 6 : o.shoulder;
    const p = pol(c, r, a);
    const out = pol(c, r + leader, a);
    const sgn = Math.cos(a) >= 0 ? 1 : -1;
    const q = [out[0] + sgn * shoulder, out[1]];
    const text = o.text === undefined ? 'R' + round2(r) : o.text;
    this._dimBlock({
      kind: 'radial', A: out, B: p, rot: 0, text,
      geom: [[p, out], [out, q]],
      arrows: [{ p, a }],
      textPos: q,
      textAlign: sgn > 0 ? 'ml' : 'mr',
      height: o.h || this.textH, layer: o.layer || 'DIM', style: o.style || 'HZ',
    });
    return this;
  }

  dimDiameter(c, r, o = {}) {
    const a = (o.angle === undefined ? 45 : o.angle) * D2R;
    const leader = o.leader === undefined ? 12 : o.leader;
    const shoulder = o.shoulder === undefined ? 6 : o.shoulder;
    const p2 = pol(c, r, a), p1 = pol(c, r, a + Math.PI);
    const text = o.text === undefined ? '%%c' + round2(2 * r) : o.text;
    if (o.through) {
      // 整条直径线 + 两端箭头（适合单一圆的零件）
      this._dimBlock({
        kind: 'diametric', A: p2, B: p1, rot: a / D2R, text,
        geom: [[p1, p2]], arrows: [{ p: p1, a: a + Math.PI }, { p: p2, a }],
        height: o.h || this.textH, layer: o.layer || 'DIM', style: o.style || 'HZ',
      });
      return this;
    }
    const out = pol(c, r + leader, a);
    const sgn = Math.cos(a) >= 0 ? 1 : -1;
    const q = [out[0] + sgn * shoulder, out[1]];
    this._dimBlock({
      kind: 'diametric', A: out, B: p1, rot: 0, text,
      geom: [[p2, out], [out, q]], arrows: [{ p: p2, a }],
      textPos: q, textAlign: sgn > 0 ? 'ml' : 'mr',
      height: o.h || this.textH, layer: o.layer || 'DIM', style: o.style || 'HZ',
    });
    return this;
  }

  dimAngular(v, p1, p2, o = {}) {
    const r = o.r === undefined ? 25 : o.r;
    const a1 = ang(v, p1), a2 = ang(v, p2);
    const q1 = pol(v, r, a1), q2 = pol(v, r, a2);
    const arcPts = [];
    const steps = 24;
    let d = a2 - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    for (let i = 0; i <= steps; i++) arcPts.push(pol(v, r, a1 + (d * i) / steps));
    const val = Math.abs(d) / D2R;
    const geom = [];
    for (let i = 0; i < arcPts.length - 1; i++) geom.push([arcPts[i], arcPts[i + 1]]);
    geom.push([v, pol(v, r + 4, a1)]);
    geom.push([v, pol(v, r + 4, a2)]);
    const mid = pol(v, r + 10, a1 + d / 2);
    this._dimBlock({ kind: 'angular', A: mid, B: v, rot: 0, text: o.text === undefined ? round2(val) + '%%d' : o.text, geom, height: o.h || this.textH, layer: o.layer || 'DIM', style: o.style || 'HZ', textPos: mid });
    return this;
  }

  // 尺寸块：几何写进 *Dn 块，实体里留 DIMENSION（CAXA/ACAD 都认，且可编辑）
  _dimBlock(o) {
    const name = '*D' + (++this.dimCount);
    const { kind, A, B, rot, text, geom, height, style } = o;
    const ents = [];
    for (const [a, b] of geom) ents.push({ k: 'line', a, b, layer: 0 });
    // 箭头
    const arrowLen = height * 2.2, arrowW = height * 0.62;
    const arrows = o.arrows || [{ p: A, a: ang(B, A) }, { p: B, a: ang(A, B) }];
    for (const ar of arrows) {
      const tip = ar.p;
      const back = pol(tip, arrowLen, ar.a);
      const nA = ar.a + Math.PI / 2;
      const s1 = pol(back, arrowW, nA), s2 = pol(back, -arrowW, nA);
      ents.push({ k: 'solid', pts: [tip, s1, s2, s2], layer: 0 });
    }
    // 尺寸文字：线性标注放尺寸线中点上方；radial/diametric/angular 由调用方给 textPos
    const mid = o.textPos || [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    let ta = (rot || 0) * D2R;
    if (ta > Math.PI / 2 + 0.01 || ta < -Math.PI / 2 - 0.01) ta += Math.PI; // 不让字倒着
    const off = height * (o.textPos ? 0.8 : 0.55);
    const tp = [mid[0] - Math.sin(ta) * off, mid[1] + Math.cos(ta) * off];
    ents.push({ k: 'text', p: tp, s: String(text), h: height, rot: ta / D2R, align: o.textAlign || (o.textPos ? 'ml' : 'bc'), layer: 0, style });
    this.blocks.push({ name, layer: 0, base: [0, 0], ents });
    if (this.explodeDims) {
      // 兜底模式：不写 DIMENSION，直接把标注几何画进图里（任何阅读器都能看到）
      for (const e of ents) this.ents.push({ ...e, layer: o.layer });
      this.blocks.pop();
      return this;
    }
    this.ents.push({ k: 'dim', block: name, A, B, kind, rot, text, layer: o.layer, style });
    this._grow(A); this._grow(B);
    return this;
  }

  // ---- 剖面线：环数组，第一个是外环，其余是孔 ----
  hatch(rings, o = {}) {
    const angle = (o.angle === undefined ? 45 : o.angle) * D2R;
    const spacing = o.spacing === undefined ? 3 : o.spacing;
    const layer = o.layer || 'HATCH';
    const outer = rings[0];
    const bb = bboxOf(outer);
    const dir = [Math.cos(angle), Math.sin(angle)];
    const norm = [-dir[1], dir[0]];
    // 沿线法向扫描，取与环的交点配对
    const ref = [bb.x0, bb.y0];
    const c0 = norm[0] * ref[0] + norm[1] * ref[1];
    const cMin = Math.min(...rings.flat().map((p) => norm[0] * p[0] + norm[1] * p[1]));
    const cMax = Math.max(...rings.flat().map((p) => norm[0] * p[0] + norm[1] * p[1]));
    const segs = [];
    for (let c = cMin + spacing * 0.5; c < cMax; c += spacing) {
      const origin = [norm[0] * c, norm[1] * c];
      const ts = [];
      for (const r of rings) ts.push(...ringHits(r, origin, dir));
      ts.sort((x, y) => x - y);
      for (let i = 0; i + 1 < ts.length; i += 2) {
        const a = pol(origin, ts[i], angle), b = pol(origin, ts[i + 1], angle);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) segs.push([a, b]);
      }
    }
    void c0;
    for (const [a, b] of segs) this.ents.push({ k: 'line', a, b, layer });
    for (const p of rings.flat()) this._grow(p);
    return this;
  }

  // ---- 图框 + 标题栏（GB 简化） ----
  frame(size = 'A3', o = {}) {
    const P = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] }[size.toUpperCase()];
    if (!P) throw new Error('未知图幅: ' + size);
    let [W, H] = P;
    if (o.orientation === 'portrait') { const t = W; W = H; H = t; }
    const m = { left: o.binding === false ? 5 : 25, right: 5, top: 5, bottom: 5, ...(o.margins || {}) };
    const x0 = m.left, y0 = m.bottom, x1 = W - m.right, y1 = H - m.top;
    this.layer('FRAME', { color: 7, lw: 0.7 });
    this.rect([0, 0], [W, H], 'FRAME');     // 纸边
    this.rect([x0, y0], [x1, y1], 'FRAME'); // 图框

    const tbOn = o.titleBlock !== false;
    const tbW = Math.min(180, x1 - x0), tbH = 56;
    const tbX = x1 - tbW;
    // 分区：上/下边数字从左到右，左/右边字母从上到下（GB/T 14689）
    // 标题栏压住的部分（下边右侧、右边下段）不画分区标记，避免叠字
    if (o.zones !== false) {
      const nx = o.zoneCols || 8, ny = o.zoneRows || 6;
      const lh = Math.min(6, (y1 - y0) / 14);
      for (let i = 1; i < nx; i++) {
        const x = x0 + ((x1 - x0) * i) / nx;
        this.line([x, y1], [x, y1 - lh * 0.7], 'FRAME');
        if (!(tbOn && x > tbX)) this.line([x, y0], [x, y0 + lh * 0.7], 'FRAME');
      }
      for (let i = 1; i < ny; i++) {
        const y = y0 + ((y1 - y0) * i) / ny;
        this.line([x0, y], [x0 + lh * 0.7, y], 'FRAME');
        if (!(tbOn && y < y0 + tbH)) this.line([x1, y], [x1 - lh * 0.7, y], 'FRAME');
      }
      for (let i = 0; i < nx; i++) {
        const x = x0 + ((x1 - x0) * (i + 0.5)) / nx;
        if (!(tbOn && x > tbX)) this.text([x, y0 + lh * 0.15], String(i + 1), { h: lh * 0.72, align: 'bc', layer: 'FRAME' });
        this.text([x, y1 - lh * 0.15], String(i + 1), { h: lh * 0.72, align: 'tc', layer: 'FRAME' });
      }
      for (let i = 0; i < ny; i++) {
        const y = y0 + ((y1 - y0) * (i + 0.5)) / ny;
        this.text([x0 + lh * 0.35, y], String.fromCharCode(65 + i), { h: lh * 0.72, align: 'mc', layer: 'FRAME' });
        if (!(tbOn && y < y0 + tbH)) this.text([x1 - lh * 0.35, y], String.fromCharCode(65 + i), { h: lh * 0.72, align: 'mc', layer: 'FRAME' });
      }
    }

    if (tbOn) {
      // 标题栏 180x56（简化的工厂用格式，右下角）
      const tw = tbW, th = tbH;
      const tx = tbX, ty = y0, t = o.title || {};
      const hs = 2.6, hv = 3.2;
      const cell = (x, y, s, hh = hs, al = 'mc') => {
        if (s === undefined || s === null || s === '') return;
        this.text([x, y], String(s), { h: hh, align: al, layer: 'TEXT' });
      };
      this.rect([tx, ty], [tx + tw, ty + th], 'FRAME');
      // 行线：0/12/24/36/56
      for (const y of [12, 24, 36]) this.line([tx, ty + y], [tx + tw, ty + y], 'FRAME');
      // 竖线：左区 0..100（标签 0..40 / 签名 40..70 / 日期 70..100），右区 100..180
      for (const x of [40, 70, 100]) this.line([tx + x, ty], [tx + x, ty + 36], 'FRAME');
      this.line([tx + 100, ty], [tx + 100, ty + th], 'FRAME');
      // 名称区（0..100 × 36..56）
      cell(tx + 50, ty + 44, t.name || '', 6);
      // 左区三行签名
      const rows = [
        [30, '设 计', t.designedBy, t.date],
        [18, '审 核', t.checkedBy, ''],
        [6, '批 准', t.approvedBy, ''],
      ];
      for (const [y, label, who, date] of rows) {
        cell(tx + 20, ty + y, label, hs);
        cell(tx + 55, ty + y, who, hs);
        cell(tx + 85, ty + y, date, hs);
      }
      // 右区：图号 / 材料 / 比例 / 单位
      const rx = tx + 140;
      cell(tx + 106, ty + 46, '图号', hs); cell(rx, ty + 46, t.drawingNumber || '', hv);
      cell(tx + 106, ty + 30, '材料', hs); cell(rx, ty + 30, t.material || '', hv);
      cell(tx + 106, ty + 18, '比例', hs); cell(tx + 128, ty + 18, t.scale || '', hs);
      cell(tx + 150, ty + 18, t.quantity ? '数量 ' + t.quantity : '', hs);
      cell(tx + 106, ty + 6, '单位', hs); cell(rx, ty + 6, t.organization || '', hs);
    }
    // 图幅标记不再写：会和分区编号叠字
    this.paper = { W, H };
    this._grow([0, 0]); this._grow([W, H]);
    return this;
  }

  _grow(p, r = 0) {
    const b = { x0: p[0] - r, y0: p[1] - r, x1: p[0] + r, y1: p[1] + r };
    if (!this.ext) this.ext = b;
    else {
      this.ext.x0 = Math.min(this.ext.x0, b.x0); this.ext.y0 = Math.min(this.ext.y0, b.y0);
      this.ext.x1 = Math.max(this.ext.x1, b.x1); this.ext.y1 = Math.max(this.ext.y1, b.y1);
    }
  }

  // ---- 序列化 ----
  toDxf() {
    const L = [];
    const p = (c, v) => { L.push(String(c), String(v)); };
    const layerName = (name) => (this.layers.has(name) ? name : '0');

    // HEADER
    p(0, 'SECTION'); p(2, 'HEADER');
    p(9, '$ACADVER'); p(1, 'AC1009');
    p(9, '$DWGCODEPAGE'); p(3, 'ANSI_936');
    p(9, '$INSBASE'); p(10, 0); p(20, 0); p(30, 0);
    const e = this.ext || { x0: 0, y0: 0, x1: 100, y1: 100 };
    p(9, '$EXTMIN'); p(10, e.x0.toFixed(3)); p(20, e.y0.toFixed(3)); p(30, 0);
    p(9, '$EXTMAX'); p(10, e.x1.toFixed(3)); p(20, e.y1.toFixed(3)); p(30, 0);
    p(9, '$LTSCALE'); p(40, 1);
    p(9, '$DIMSCALE'); p(40, this.dimScale);
    p(9, '$TEXTSTYLE'); p(7, 'HZ');
    p(9, '$CLAYER'); p(8, 'OUTLINE');
    p(9, '$LUNITS'); p(70, 2);
    p(0, 'ENDSEC');

    // TABLES
    p(0, 'SECTION'); p(2, 'TABLES');
    // LTYPE
    const pat = {
      CONTINUOUS: [], DASHED: [6, -3], HIDDEN: [3, -2], CENTER: [12, -3, 3, -3], PHANTOM: [12, -3, 3, -3, 3, -3],
    };
    p(0, 'TABLE'); p(2, 'LTYPE'); p(70, this.linetypes.size);
    for (const lt of this.linetypes) {
      const d = pat[lt] || [];
      p(0, 'LTYPE'); p(2, lt); p(70, 0);
      p(3, d.length ? 'Dash pattern' : 'Solid line'); p(72, 65);
      p(73, d.length ? 2 : 0); p(40, d.filter((x) => x > 0).reduce((a, b) => a + b, 0));
      d.forEach((v) => p(49, v)); // 49 重复即为 dash pattern 元素
    }
    p(0, 'ENDTAB');
    // LAYER
    p(0, 'TABLE'); p(2, 'LAYER'); p(70, this.layers.size);
    for (const [name, o] of this.layers) {
      p(0, 'LAYER'); p(2, name); p(70, 0); p(62, o.color); p(6, o.ltype);
    }
    p(0, 'ENDTAB');
    // STYLE
    p(0, 'TABLE'); p(2, 'STYLE'); p(70, this.styles.size + 1);
    p(0, 'STYLE'); p(2, 'STANDARD'); p(70, 0); p(40, 0); p(41, 1); p(50, 0); p(71, 0); p(42, 2.5);
    p(3, this.font); p(4, '');
    for (const [name, o] of this.styles) {
      p(0, 'STYLE'); p(2, name); p(70, 0); p(40, 0); p(41, 1); p(50, 0); p(71, 0); p(42, this.textH);
      p(3, o.font); p(4, o.big);
    }
    p(0, 'ENDTAB');
    // DIMSTYLE
    p(0, 'TABLE'); p(2, 'DIMSTYLE'); p(70, 1);
    p(0, 'DIMSTYLE'); p(2, 'STANDARD'); p(70, 0);
    p(40, 1); p(41, this.textH * 0.8); p(42, 1.2); p(44, 2.5); p(140, this.textH); p(147, 0.6);
    p(77, 1); p(78, 8);
    p(0, 'ENDTAB');
    p(0, 'ENDSEC');

    // BLOCKS
    p(0, 'SECTION'); p(2, 'BLOCKS');
    for (const blk of this.blocks) {
      p(0, 'BLOCK'); p(8, layerName(blk.layer || '0')); p(2, blk.name); p(70, 1);
      p(10, blk.base ? blk.base[0] : 0); p(20, blk.base ? blk.base[1] : 0); p(30, 0);
      p(3, blk.name); p(1, '');
      this._emit(blk.ents, p, layerName);
      p(0, 'ENDBLK'); p(8, layerName(blk.layer || '0'));
    }
    // 必需的模型/图纸空间块
    for (const nm of ['*MODEL_SPACE', '*PAPER_SPACE']) {
      p(0, 'BLOCK'); p(8, '0'); p(2, nm); p(70, 0); p(10, 0); p(20, 0); p(30, 0); p(3, nm); p(1, '');
      p(0, 'ENDBLK'); p(8, '0');
    }
    p(0, 'ENDSEC');

    // ENTITIES
    p(0, 'SECTION'); p(2, 'ENTITIES');
    this._emit(this.ents, p, layerName);
    p(0, 'ENDSEC');
    p(0, 'EOF');
    return L.join('\r\n') + '\r\n';
  }

  _emit(ents, p, layerName) {
    for (const en of ents) {
      const ly = layerName(en.layer);
      switch (en.k) {
        case 'line':
          p(0, 'LINE'); p(8, ly);
          p(10, fmt(en.a[0])); p(20, fmt(en.a[1])); p(30, 0);
          p(11, fmt(en.b[0])); p(21, fmt(en.b[1])); p(31, 0);
          break;
        case 'circle':
          p(0, 'CIRCLE'); p(8, ly);
          p(10, fmt(en.c[0])); p(20, fmt(en.c[1])); p(30, 0); p(40, fmt(en.r));
          break;
        case 'arc':
          p(0, 'ARC'); p(8, ly);
          p(10, fmt(en.c[0])); p(20, fmt(en.c[1])); p(30, 0); p(40, fmt(en.r));
          p(50, fmt(en.a0)); p(51, fmt(en.a1));
          break;
        case 'pl': {
          // 顶点序列：直线段带 bulge=0；弧段在起点带 bulge=tan(Δθ/4)
          const vs = [];
          for (const s of en.pts) {
            if (Array.isArray(s)) { vs.push({ p: s, b: 0 }); continue; }
            if (s.p) { vs.push({ p: s.p, b: 0 }); continue; }
            if (!s.arc) continue;
            const [cx, cy, r, a0, a1] = s.arc;
            let d = a1 - a0;                       // 正=逆时针，负=顺时针（保留符号）
            if (Math.abs(d) < 1e-9) d = 360;
            const bulge = Math.tan((d * D2R) / 4);
            if (!vs.length) vs.push({ p: pol([cx, cy], r, a0 * D2R), b: 0 });
            vs[vs.length - 1].b = bulge;                       // 上一段是弧
            vs.push({ p: pol([cx, cy], r, a1 * D2R), b: 0 });  // 弧的终点
          }
          p(0, 'POLYLINE'); p(8, ly); p(66, 1);
          p(10, 0); p(20, 0); p(30, 0);
          p(70, en.close ? 1 : 0);
          if (en.width) { p(40, fmt(en.width)); p(41, fmt(en.width)); }
          for (const v of vs) {
            p(0, 'VERTEX'); p(8, ly);
            p(10, fmt(v.p[0])); p(20, fmt(v.p[1])); p(30, 0);
            if (v.b) p(42, fmt(v.b));
          }
          p(0, 'SEQEND'); p(8, ly);
          break;
        }
        case 'solid':
          p(0, 'SOLID'); p(8, ly);
          en.pts.forEach((q, i) => { p(10 + i, fmt(q[0])); p(20 + i, fmt(q[1])); p(30 + i, 0); });
          break;
        case 'text': {
          const al = alignCode(en.align);
          p(0, 'TEXT'); p(8, ly);
          p(10, fmt(en.p[0])); p(20, fmt(en.p[1])); p(30, 0);
          p(40, fmt(en.h)); p(1, sym(en.s));
          if (en.rot) p(50, fmt(en.rot));
          p(7, en.style || 'HZ');
          if (al.h || al.v) {
            p(72, al.h); p(73, al.v);
            p(11, fmt(en.p[0])); p(21, fmt(en.p[1])); p(31, 0);
          }
          break;
        }
        case 'dim':
          p(0, 'DIMENSION'); p(8, ly); p(2, en.block);
          p(10, fmt(en.A[0])); p(20, fmt(en.A[1])); p(30, 0);
          p(11, fmt((en.A[0] + en.B[0]) / 2)); p(21, fmt((en.A[1] + en.B[1]) / 2)); p(31, 0);
          p(70, dimType(en.kind));
          p(1, en.text === undefined ? '' : en.text);
          p(3, 'STANDARD');
          p(13, fmt(en.B[0])); p(23, fmt(en.B[1])); p(33, 0);
          p(14, fmt(en.A[0])); p(24, fmt(en.A[1])); p(34, 0);
          if (en.kind === 'linear' || en.kind === 'aligned') p(50, fmt(en.rot || 0));
          p(42, fmt(Math.hypot(en.A[0] - en.B[0], en.A[1] - en.B[1])));
          break;
        default: break;
      }
    }
  }

  save(file) {
    const txt = this.toDxf();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const enc = writeEncoded(file, txt);
    return { path: file, encoding: enc, bytes: fs.statSync(file).size, entities: this.ents.length, blocks: this.blocks.length };
  }
}

function fmt(v) {
  const n = Number(v);
  if (!isFinite(n)) return '0';
  return (Math.round(n * 1e5) / 1e5).toString();
}

// Ø / ° / ± 用 DXF 转义写（GBK 里没有 Ø，直接写会变成 ?）
function sym(s) {
  return String(s).replace(/\u00d8/g, '%%c').replace(/\u00b0/g, '%%d').replace(/\u00b1/g, '%%p');
}

function round2(v) { return Math.round(v * 100) / 100; }

function alignCode(a) {
  // DXF: 72 水平 0=left 1=center 2=right 3=aligned 4=middle ; 73 垂直 0=baseline 1=bottom 2=middle 3=top
  const map = {
    ml: { h: 0, v: 0 }, mc: { h: 1, v: 0 }, mr: { h: 2, v: 0 },
    bl: { h: 0, v: 1 }, bc: { h: 1, v: 1 }, br: { h: 2, v: 1 },
    tl: { h: 0, v: 3 }, tc: { h: 1, v: 3 }, tr: { h: 2, v: 3 },
  };
  return map[a] || map.ml;
}

// 0=rotated 1=aligned 2=angular 3=diametric 4=radius 5=angular3pt 6=ordinate
function dimType(k) {
  return { linear: 0, aligned: 1, angular: 2, diametric: 3, radial: 4 }[k] ?? 0;
}

// ---------------------------------------------------------------- 兼容入口 --
// 旧接口：dxf(entities, out, opts)，实体为 {t:'line'|'rect'|'circle'|'arc'|'polyline'|'text'|'dim'|'hatch'|'frame'}
function dxf(entities, out, opts = {}) {
  const d = new Drawing({ explodeDims: opts.explodeDims });
  const defLayer = opts.layer || 'OUTLINE';
  for (const e of entities || []) {
    const ly = e.layer || defLayer;
    switch (e.t) {
      case 'line': d.line(e.a, e.b, ly); break;
      case 'rect': d.rect(e.a, e.b, ly); break;
      case 'circle': d.circle(e.c, e.r, ly); break;
      case 'arc': d.arc(e.c, e.r, e.a0, e.a1, ly); break;
      case 'polyline': d.polyline(e.points || [], { close: e.close, layer: ly }); break;
      case 'text': d.text(e.p, e.s, { h: e.h, rot: e.rot || 0, align: e.align || 'ml', layer: ly }); break;
      case 'dim':
        if (e.kind === 'radial') d.dimRadial(e.c, e.r, e);
        else if (e.kind === 'diameter') d.dimDiameter(e.c, e.r, e);
        else if (e.kind === 'angular') d.dimAngular(e.v, e.p1, e.p2, e);
        else if (e.kind === 'aligned') d.dimAligned(e.p1, e.p2, e);
        else d.dimLinear(e.p1, e.p2, e);
        break;
      case 'hatch': d.hatch(e.rings || [e.points], e); break;
      case 'frame': d.frame(e.size || 'A3', e); break;
      default: break;
    }
  }
  return d.save(out);
}

module.exports = { Drawing, dxf, ringArea, ringHits, bboxOf };
