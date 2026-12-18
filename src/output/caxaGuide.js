// CAXA 3D 建模指导（Markdown）：由 IR + 后端能力表生成，不再按 spec 特征类型手写分支。
// 坐标一律用模型坐标：X 向右、Y 向后、Z 向上。
import { featureSummary, preflightIR, shapeSummary } from '../model/ir.js';
import { planFromSpec } from '../model/planner.js';
import { caxaCapabilities } from '../adapters/caxa/capabilities.js';

const fmt = (v) => (typeof v === 'number' ? (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : +v.toFixed(1)) : v);

export function buildCaxaGuide(spec, modelJson, recipe, ir) {
  if (!ir) ir = modelJson.ir;
  if (!ir) ir = planFromSpec(spec, { dims: modelJson.dims }).ir;
  const preflight = preflightIR(ir, caxaCapabilities);
  const d = modelJson.dims;
  const L = [];
  L.push(`# CAXA 3D 建模指导 · ${spec.name}`);
  L.push('');
  L.push('> 由 threeview2iso 自动生成（数据来源：规范化特征 IR + CAXA 后端能力表）。可直接交给在 CAXA 3D 里操作的 AI 或人。');
  if (spec.note) L.push(`> 图纸判读说明：${spec.note}`);
  L.push('');
  L.push('## 1. 目标与验收');
  L.push('');
  L.push('| 项目 | 值 |');
  L.push('| --- | --- |');
  L.push(`| 单位 | ${modelJson.units} |`);
  L.push(`| 包围盒 | X ${fmt(d.X)} × Y ${fmt(d.Y)} × Z ${fmt(d.Z)} |`);
  L.push(`| 体积（预览网格，参考） | ${Number(modelJson.volume).toFixed(1)} cm³ |`);
  L.push(`| 特征数 | ${ir.features.length} 个（base 之外） |`);
  L.push(`| CAXA 后端预检 | ${preflight.ok ? 'PASS（全部支持）' : `FAIL（${preflight.unsupported.length} 个不支持）`} |`);
  L.push('');
  L.push('完成后用 CAXA 的测量/包围盒功能核对：**X/Y/Z 与上表一致（容差 ≤ 0.5）**。');
  L.push('');
  L.push('## 2. 坐标约定（CAXA 全局坐标）');
  L.push('');
  L.push('- 原点在包围盒最小角，零件落在第一象限；**X 向右、Y 向后（俯视图向上）、Z 向上**。');
  L.push('- IR 中的所有坐标都已是该坐标系；spec 的俯视 y 已在 planner 中换算一次（Y = 深度 − y）。');
  L.push('- **图纸上的虚线（不可见轮廓）与点画线（轴线/对称中心线/剖切线）只是参考，不能当成实体结构去建；实体一律以下表为准。**');
  L.push('- 圆柱轴向：X 向 = 左右水平；Y 向 = 前后水平；Z 向 = 竖直。');
  L.push('');
  L.push('## 3. 特征参数表（IR，已换算到 CAXA 坐标）');
  L.push('');
  L.push('| # | 操作 | 类型 | 形状 / 参数 | 后端支持 | 备注 |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  ir.features.forEach((f, i) => {
    const verdict = caxaCapabilities.check(f.shape, f);
    const label = (f.label || '').replace(/\|/g, '/');
    const what = shapeSummary(f.shape).replace(/\|/g, '/');
    L.push(`| ${i + 1} | ${f.op === 'add' ? '加料（并）' : '减料（布尔减）'} | ${f.sourceType || f.shape.type} | ${what} | ${verdict.ok ? '✓' : '✗'} | ${label} |`);
  });
  L.push('');
  if (ir.base) {
    L.push(`**底板（base）**：${ir.base.profile === 'rect' ? '矩形' : `俯视剪影（${(ir.base.contours || []).length} 环）`}，Z 0~${fmt(ir.base.height)}。`);
    L.push('');
  }
  L.push('## 4. 后端能力预检');
  L.push('');
  if (preflight.ok) {
    L.push(`- 全部 ${ir.features.length} 个特征均在 CAXA COM 后端能力范围内，可直接自动建模。`);
  } else {
    L.push(`- 有 ${preflight.unsupported.length} 个特征当前 CAXA COM 后端不支持：`);
    for (const u of preflight.unsupported) {
      L.push(`  - **${u.id}（${u.type}）** ${u.summary}：${u.reason}`);
      for (const alt of u.alternatives || []) L.push(`    - 可选替代：${alt}`);
    }
    L.push('- 自动化流程会在启动 CAXA 之前预检并报错退出；加 `--allow-partial` 可跳过，但最终校验会判 FAIL。');
  }
  L.push('');
  L.push('## 5. CAXA 操作步骤（按顺序）');
  L.push('');
  L.push('1. **新建零件**，单位 mm，全局坐标系按第 2 节。');
  recipe.forEach((s, i) => L.push(`${i + 2}. \`${s.op}\` — ${s.desc}`));
  L.push(`${recipe.length + 2}. **每步布尔后回读包围盒**（CAXA 的测量/属性），不要只看显示。`);
  L.push(`${recipe.length + 3}. **另存为带版本号的新文件名**（如 \`part-v2.ics\`），不要覆盖已存在的同名文件。`);
  L.push(`${recipe.length + 4}. **导出截图/轴测图**，并与交付的 \`axonometric.png\` 对照朝向与特征。`);
  L.push('');
  L.push('## 6. CAXA 已知限制（由能力表生成）');
  L.push('');
  for (const item of caxaCapabilities.limitations) L.push(`- ${item}`);
  L.push('');
  L.push('通用规避（宿主已处理或操作注意）：');
  L.push('');
  L.push('- 长方体 z 偏移：宿主用“先建 0~z2 再切 0~z1”处理；手工建块同理。');
  L.push('- 带圆弧的轮廓：planner 会把圆/圆弧离散成点列再拉伸，避免 CAXA `CreateArc` 卡死。');
  L.push('- 圆/孔的轴向：沿 X/Y 的圆柱用「圆柱」命令并指定轴向点对点，别默认 Z 向。');
  L.push('- 另存同名文件会弹覆盖确认模态框：永远用新文件名。');
  L.push('');
  L.push('## 7. 校验清单');
  L.push('');
  L.push(`- [ ] 包围盒 X=${fmt(d.X)}、Y=${fmt(d.Y)}、Z=${fmt(d.Z)}（容差 0.5）`);
  L.push(`- [ ] 体积约 ${Number(modelJson.volume).toFixed(1)} cm³（预览网格值，±10%）`);
  const cuts = ir.features.filter((f) => f.op === 'cut');
  if (cuts.length) {
    L.push(`- [ ] 减料特征 ${cuts.length} 个都已在位：`);
    for (const f of cuts) L.push(`  - ${f.id} ${f.label || ''}：${featureSummary(f)}`);
  }
  L.push('- [ ] 所有布尔并/减都已生效（无残留重叠体）');
  L.push('');
  L.push('## 8. 机器可读步骤（recipe）');
  L.push('');
  recipe.forEach((s, i) => L.push(`${i + 1}. \`${s.op}\` — ${s.desc}`));
  L.push('');
  L.push('> 自动建模入口：`tvi caxa build <图纸> --spec <spec.json>`（主库适配层 `src/adapters/caxa/`）。');
  L.push('');
  return L.join('\n');
}
