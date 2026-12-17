// CAXA 3D 建模指导（Markdown）：把 spec + model.json 翻成"在 CAXA 里怎么点/怎么建"的步骤书。
// 坐标一律用模型坐标：X 向右、Y 向后、Z 向上；spec 的 y（俯视向下）在这里换算成 Y = 深度 - y。
// 同时把 CAXA 的已知限制（桥/COM 实测）写成规避方案。

const fmt = (v) => (typeof v === 'number' ? (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : +v.toFixed(1)) : v);

function cvt2D(x, y, Ydim) {
  return [fmt(x), fmt(Ydim - y)];
}

export function buildCaxaGuide(spec, modelJson, recipe) {
  const X = modelJson.dims.X;
  const Y = modelJson.dims.Y;
  const Z = modelJson.dims.Z;
  const L = [];
  L.push(`# CAXA 3D 建模指导 · ${spec.name}`);
  L.push('');
  L.push('> 由 threeview2iso 自动生成（数据来源：spec + model.json）。可直接交给在 CAXA 3D 里操作的 AI 或人。');
  if (spec.note) L.push(`> 图纸判读说明：${spec.note}`);
  L.push('');
  L.push('## 1. 目标与验收');
  L.push('');
  L.push('| 项目 | 值 |');
  L.push('| --- | --- |');
  L.push(`| 单位 | ${modelJson.units} |`);
  L.push(`| 包围盒 | X ${fmt(X)} × Y ${fmt(Y)} × Z ${fmt(Z)} |`);
  L.push(`| 体积（参考） | ${Number(modelJson.volume).toFixed(1)} cm³ |`);
  L.push(`| 特征数 | ${spec.features.length} 步（见第 3 节） |`);
  L.push('');
  L.push('完成后用 CAXA 的测量/包围盒功能核对：**X/Y/Z 与上表一致（容差 ≤ 0.5）**。');
  L.push('');
  L.push('## 2. 坐标约定（CAXA 全局坐标）');
  L.push('');
  L.push('- 原点在包围盒最小角，零件落在第一象限；**X 向右、Y 向后（俯视图向上）、Z 向上**。');
  L.push('- 尺寸中的 y 若来自俯视图（自上向下量），换算为 `Y = ' + fmt(Y) + ' − y`。');
  L.push('- **图纸上的虚线（不可见轮廓，缩压后可能看起来像虚线的点画线）与点画线（轴线/对称中心线/剖切线）只是参考，不能当成实体结构去建；实体一律以下表为准。**');
  L.push('- 圆柱轴向：X 向 = 左右水平；Y 向 = 前后水平；Z 向 = 竖直。CAXA 里用「圆柱/拉伸」时注意选对草图平面与轴向。');
  L.push('');
  L.push('## 3. 特征参数表（已换算到 CAXA 坐标）');
  L.push('');
  L.push('| # | 操作 | 特征 | 位置 / 范围（CAXA 坐标） | 备注 |');
  L.push('| --- | --- | --- | --- | --- |');
  let idx = 0;
  for (const f of spec.features) {
    idx++;
    const label = (f.label || '').replace(/\|/g, '/');
    if (f.type === 'boss' || f.type === 'bore') {
      const op = f.type === 'boss' ? '加圆柱（并）' : '减圆柱（布尔减）';
      if (f.axis === 'X' || f.axis === 'Y') {
        const ax = f.axis;
        const yM = ax === 'X' ? fmt(Y - Number(f.axisLine.y)) : null;
        const c = ax === 'X'
          ? `沿 X 的圆柱，轴线 Y=${yM}、Z=${fmt(Number(f.axisLine.z))}，X ${f.x?.[0]}~${f.x?.[1]}`
          : `沿 Y 的圆柱，轴线 X=${fmt(Number(f.axisLine.x))}、Z=${fmt(Number(f.axisLine.z))}，Y ${fmt(Y - f.y?.[1])}~${fmt(Y - f.y?.[0])}`;
        L.push(`| ${idx} | ${op} | 水平圆柱 Ø${fmt(Number(f.d))} | ${c} | ${label} |`);
      } else {
        const [mx, my] = cvt2D(Number(f.at[0]), Number(f.at[1]), Y);
        L.push(`| ${idx} | ${op} | Z 向圆柱 Ø${fmt(Number(f.d))} | 圆心 (X=${mx}, Y=${my})，Z ${fmt(Number(f.z[0]))}~${fmt(Number(f.z[1]))} | ${label} |`);
      }
    } else if (f.type === 'add_box' || f.type === 'cut_box') {
      L.push(`| ${idx} | ${f.type === 'add_box' ? '加长方体（并）' : '减长方体（布尔减）'} | 长方体 | X ${fmt(f.x[0])}~${fmt(f.x[1])}，Y ${fmt(Y - f.y[1])}~${fmt(Y - f.y[0])}，Z ${fmt(f.z[0])}~${fmt(f.z[1])} | ${label} |`);
    } else if (f.type === 'add_prism' || f.type === 'cut_prism') {
      const ax = f.axis || 'X';
      const range = f.range || (ax === 'X' ? f.x : ax === 'Y' ? f.y : f.z);
      let rtxt = `${ax} ${range[0]}~${range[1]}`;
      if (ax === 'Y') rtxt = `Y ${fmt(Y - range[1])}~${fmt(Y - range[0])}`;
      L.push(`| ${idx} | ${f.type === 'add_prism' ? '加拉伸体（并）' : '减拉伸体（布尔减）'} | 多边形拉伸（沿 ${ax}，${(f.points || []).length} 点） | ${rtxt} | ${label} |`);
      if (f.points && f.points.length <= 16) {
        const pts = f.points.map(([u, v]) => (ax === 'X' ? `(${fmt(u)},${fmt(v)})` : `(${fmt(u)},${fmt(v)})`)).join(' ');
        L.push(`|  |  | 轮廓（${ax === 'X' ? 'Y,Z' : ax === 'Y' ? 'X,Z' : 'X,Y'}） | ${pts} |  |`);
      }
    } else if (f.type === 'cut_slot') {
      const ax = f.axis || 'X';
      L.push(`| ${idx} | 切 U 型槽 | 宽 ${fmt(Number(f.width))} 深 ${fmt(Number(f.depth))} | ${ax} 向 ${f.side} 侧切入，横向中心 ${fmt(Number(f.center))}，Z ${fmt(Number(f.z[0]))}~${fmt(Number(f.z[1]))} | ${label} |`);
    } else {
      L.push(`| ${idx} | ${f.type} | — | ${label} | 详见 spec |`);
    }
  }
  L.push('');
  L.push('## 4. CAXA 操作步骤（按顺序）');
  L.push('');
  L.push('1. **新建零件**，单位 mm，全局坐标系按第 2 节。');
  if (spec.z.baseTop > 0) {
    L.push('2. **建底面轮廓**：');
    L.push(`   - 若 \`baseProfile = silhouette\`：按俯视轮廓画闭合草图（或导入 \`model.obj\` 的底面轮廓作参考），拉伸 Z 0~${fmt(spec.z.baseTop)}。`);
    if (spec.baseProfile === 'rect') {
      L.push(`   - 本件 \`baseProfile = rect\`：直接用规格 ${fmt(X)} × ${fmt(Y)} 的矩形/多边形草图拉伸 Z 0~${fmt(spec.z.baseTop)}。`);
    }
  } else {
    L.push('2. **底面轮廓**由第 3 节第 1 个特征（通常是一次底面拉伸）给出，按表执行即可。');
  }
  L.push('3. **按第 3 节表逐条做**：加料特征先做完并集，再做减料特征（或按表顺序，布尔顺序一般不影响结果）。');
  L.push('4. **每步布尔后回读包围盒**（CAXA 的测量/属性），不要只看显示。');
  L.push('5. **另存为带版本号的新文件名**（如 `part-v1.ics`），不要覆盖已存在的同名文件。');
  L.push('6. **导出截图/轴测图**，并与交付的 `axonometric.png` 对照朝向与特征。');
  L.push('');
  L.push('## 5. CAXA 已知限制与规避（实测踩坑）');
  L.push('');
  L.push('1. **长方体/块的 z1 偏移可能被忽略**：块只从 z=0 起、高度取 z2−z1。需要 z 偏移时：先建 0~H 的长方体，再用 z 0~h 的块切掉底部；或改用圆柱（圆柱的 pz 偏移生效）。');
  L.push('2. **带圆弧的拉伸轮廓可能卡死 CAXA**：圆/圆角先离散成点列（弦高 < 0.01 mm）再拉伸；卡死后只能重启，未保存的场景会丢。');
  L.push('3. **只支持沿 Z 正向拉伸时**（桥/MCP 常见限制）：');
  L.push('   - 沿 X/Y 的板（菱形板、耳板等）：先用长方体做坯，再用**大半径圆柱当平面**切斜边（见下），端头用圆柱并集；或换用 CAXA 的"在平面画草图沿任意方向拉伸"功能。');
  L.push('4. **圆/孔的轴向**：沿 X/Y 的圆柱用「圆柱」命令并指定轴向点对点；别默认 Z 向。');
  L.push('5. **另存同名文件**会弹覆盖确认模态框，可能卡住自动化主线程 → 永远用新文件名。');
  L.push('');
  // 本件特别提示：含轴 X/Y 的拉伸体
  const extXY = spec.features.filter((f) => (f.type === 'add_prism' || f.type === 'cut_prism') && f.axis && f.axis !== 'Z');
  if (extXY.length) {
    L.push('### 本件特别提示（有沿 X/Y 拉伸的多边形）');
    L.push('');
    for (const f of extXY) {
      const ax = f.axis;
      const range = f.range || (ax === 'X' ? f.x : f.y);
      let rng = `${ax} ${fmt(range[0])}~${fmt(range[1])}`;
      if (ax === 'Y') rng = `Y ${fmt(Y - range[1])}~${fmt(Y - range[0])}`;
      L.push(`- **${f.label || f.type}**：沿 ${ax} 拉伸，范围 ${rng}。`);
      // 把轮廓点换算到 CAXA 坐标：axis X 的点是 (y_top, z) → (Y, Z)；axis Y 的点是 (x, z) → (X, Z)
      if (f.points && f.points.length) {
        const pts = f.points.map(([u, v]) => (ax === 'X' ? `(${fmt(Y - u)}, ${fmt(v)})` : `(${fmt(u)}, ${fmt(v)})`));
        L.push(`  - 在 ${ax === 'X' ? 'YZ' : 'XZ'} 平面画闭合轮廓草图（${pts.length} 点，${ax === 'X' ? 'Y,Z' : 'X,Z'} 坐标）：`);
        L.push('');
        L.push('    ```text');
        for (let i = 0; i < pts.length; i += 8) L.push('    ' + pts.slice(i, i + 8).join(' '));
        L.push('    ```');
        L.push('');
        L.push(`  - 沿 ${ax} 从 ${fmt(ax === 'Y' ? Y - range[1] : range[0])} 拉伸到 ${fmt(ax === 'Y' ? Y - range[0] : range[1])}（长 ${fmt(Math.abs(range[1] - range[0]))}），与主体并集。`);
      }
      L.push('  - 若自动化桥只支持沿 Z 拉伸：可先做长方体坯，再用**大半径圆柱当平面**切斜边（半径 R 取 1500 档，轴线放在每条边外侧法向偏移 R 处，弦高 ≈ L²/(2R) 很小），端头用圆柱并集，最后并/减中央圆柱与孔。');
    }
    L.push('');
  }
  L.push('## 6. 校验清单');
  L.push('');
  L.push(`- [ ] 包围盒 X=${fmt(X)}、Y=${fmt(Y)}、Z=${fmt(Z)}（容差 0.5）`);
  L.push(`- [ ] 体积约 ${Number(modelJson.volume).toFixed(1)} cm³（±10%）`);
  const holes = spec.features.filter((f) => f.type === 'bore');
  if (holes.length) {
    L.push(`- [ ] 减料特征 ${holes.length} 个（孔/槽）都已在位：`);
    for (const f of holes) {
      if (f.at) L.push(`  - Ø${fmt(Number(f.d))} @ (X=${fmt(f.at[0])}, Y=${fmt(Y - f.at[1])})，Z ${fmt(Number(f.z[0]))}~${fmt(Number(f.z[1]))}`);
      else if (f.axisLine) L.push(`  - Ø${fmt(Number(f.d))} 沿 ${f.axis}，轴线 Y=${fmt(Y - Number(f.axisLine.y ?? 0))} Z=${fmt(Number(f.axisLine.z ?? 0))}`);
    }
  }
  L.push('- [ ] 所有布尔并/减都已生效（无残留重叠体）');
  L.push('');
  L.push('## 7. 机器可读步骤（recipe）');
  L.push('');
  recipe.forEach((s, i) => L.push(`${i + 1}. \`${s.op}\` — ${s.desc}`));
  L.push('');
  L.push('> 接线提示：`src/adapters/caxa/index.js` 预留了 COM 适配接口（connect/newScene/applyStep/measure/save/capture），');
  L.push('> 接入后可直接把上面的 recipe 依次送入 `applyStep`，每步后 `measure` 校验包围盒。');
  L.push('');
  return L.join('\n');
}
