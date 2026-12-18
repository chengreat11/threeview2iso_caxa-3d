// CAXA 3D COM 后端的能力声明。指南/预检/适配器共用这一份事实来源。
//
// 已知限制（ICAPI）：
//   · IZProfile 固定在 XY 平面，CreateExtrudeFeature 只沿 Z 拉伸 → 不支持沿 X/Y 的 prism；
//   · 圆柱支持任意轴（这里只支持轴对齐，与 planner 生成的形状一致）；
//   · add_arch 在 planner 中已展开为沿 Y 的 prism，因此同样不支持。
export const caxaCapabilities = {
  name: 'caxa-com',
  check(shape) {
    if (!shape || !shape.type) return { ok: false, reason: '缺少形状定义' };
    if (shape.type === 'box') return { ok: true };
    if (shape.type === 'cylinder') {
      const [p0, p1] = [shape.p0, shape.p1];
      const same = (a, b) => Math.abs(a - b) < 1e-9;
      const axis =
        (same(p0[0], p1[0]) && same(p0[1], p1[1]) && !same(p0[2], p1[2])) ? 'Z'
        : (same(p0[1], p1[1]) && same(p0[2], p1[2]) && !same(p0[0], p1[0])) ? 'X'
        : (same(p0[0], p1[0]) && same(p0[2], p1[2]) && !same(p0[1], p1[1])) ? 'Y'
        : null;
      if (!axis) {
        return { ok: false, reason: '圆柱轴线不是 X/Y/Z 轴对齐', alternatives: ['拆分为轴对齐圆柱 + 布尔', '在 CAXA 中手工建模'] };
      }
      return { ok: true };
    }
    if (shape.type === 'prism') {
      if (shape.axis === 'Z') return { ok: true };
      return {
        ok: false,
        reason: `沿 ${shape.axis} 拉伸的多边形：CAXA ICAPI 的 IZProfile 固定在 XY 平面，CreateExtrudeFeature 只能沿 Z 拉伸`,
        alternatives: [
          '用大半径圆柱近似斜面（弦高 ≈ L²/(8R)，如 R=5000mm 时约 0.11mm）',
          '在 CAXA 中手动画 YZ/XZ 轮廓并沿 X/Y 拉伸',
          '给 COM 宿主/recipe 补沿 X/Y 拉伸能力（CreateSweepFeature 等待验证）',
        ],
      };
    }
    return { ok: false, reason: `未知形状类型 ${shape.type}`, alternatives: [] };
  },
  limitations: [
    '沿 X/Y 拉伸的多边形不支持（IZProfile 固定在 XY 平面）',
    '圆柱必须是轴对齐（X/Y/Z）',
    '带圆弧的轮廓会由规划器离散成点列再拉伸（规避 CAXA 卡死）',
  ],
};

export default caxaCapabilities;
