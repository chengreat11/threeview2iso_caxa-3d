// 建模任务书（prompt.md）：给三维建模 AI / 人的可执行步骤。
export function buildPrompt(spec, modelJson, recipe) {
  const d = modelJson.dims;
  const L = [];
  L.push(`# 零件建模任务书 · ${spec.name}`);
  L.push('');
  L.push(`> 由 threeview2iso 生成。spec 来源：${modelJson.source?.spec || '—'}`);
  if (spec.note) L.push(`> 说明：${spec.note}`);
  L.push('');
  L.push('## 1. 总体尺寸');
  L.push('');
  L.push('| X（宽） | Y（深） | Z（高） | 单位 |');
  L.push('| --- | --- | --- | --- |');
  L.push(`| ${d.X} | ${d.Y} | ${d.Z} | ${modelJson.units} |`);
  L.push('');
  L.push('## 2. 坐标系约定');
  L.push('');
  L.push('- 原点：包围盒最小角；**X 向右、Y 向后（俯视图向上）、Z 向上**');
  L.push('- spec 里所有坐标都是"俯视图局部坐标"：x 自左向右、y 自上向下；建模时 y 只换算一次（Y = 深度 − y）');
  L.push('- 单位与输出一致（由 --scale / --len 决定；未标定时为像素单位）');
  L.push('');
  L.push('## 3. 建模步骤（按顺序执行）');
  L.push('');
  recipe.forEach((s, i) => {
    L.push(`${i + 1}. \`${s.op}\` — ${s.desc}`);
  });
  L.push('');
  L.push('## 4. 不确定项 / 需人工确认');
  L.push('');
  L.push('1. 视觉壳只多不少：不可见凹槽/倒角不会出现；悬空结构需在 spec 里显式"先切后加"。');
  L.push('2. 通孔/盲孔由 spec 的 z 区间给定，不自动判定。');
  L.push('3. 螺纹、花键、齿轮齿形不生成。');
  L.push('4. 比例若未标定，尺寸以像素为单位，需人工用 --scale / --len 复核。');
  L.push('');
  L.push('## 5. 诊断');
  L.push('');
  for (const w of modelJson.diagnostics?.warnings || []) L.push(`- ${w}`);
  L.push('');
  return L.join('\n');
}
