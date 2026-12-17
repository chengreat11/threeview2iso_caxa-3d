# threeview2iso

三视图工程图 → **读图**（视图切分 / 角色判定 / 剖视检测 / 圆 / 标注 / 比例）→ **半自动堆叠建模** → 轴测图 + 建模任务书。

> 本次重写（v0.2.0）：清空旧实现、按 `docs/` 下 4 份规范重构。**读图是重点**（本轮做深），
> 三维重建保留 spec 堆叠基线；主库里的 CAXA 适配层仍为接口占位（见 `src/adapters/caxa/`）。
> 真正驱动 CAXA 3D 2024 建实体的 COM 接入层独立放在 `caxa-com/`，与主库分开维护。

## 运行

```bash
npm install          # 首次：只有 pngjs / jpeg-js 两个纯 JS 依赖
npm test             # 回归测试（16 项）
node src/cli/index.js --help
```

两种用法（或 `node src/cli/index.js ...`）：

```bash
# 1) 读图：输出 reading.json + reading.png（诊断图）
node src/cli/index.js read fixtures/rocker-arm.jpg -o out/rocker-arm
node src/cli/index.js read fixtures/bearing-support.jpg -o out/bearing-support --len top.w=62

# 2) 半自动堆叠建模：俯视剪影 + spec → model.json / model.obj / axonometric.png / prompt.md
node src/cli/index.js build fixtures/rocker-arm.jpg --spec fixtures/rocker-arm.spec.json -o out/rocker-arm-build --res 200
node src/cli/index.js build fixtures/bearing-support.jpg --spec fixtures/bearing-support.spec.json \
     --box top=57,532,307,718 --len top.w=62 --res 200 -o out/bearing-support-build
```

也可以 `tvi read ...`（bin 已声明）或用 `tvi.cmd`（Windows 启动器）。

## 目录分工

```
docs/                规范与文档（4 份标准 + 架构说明）
  国标图线.md          线型/线宽 → 信息等级（粗细线分离、虚线/点画线/剖面线语义）
  剖视图识读.md        剖视 vs 外形视图、视图切分（填充+腐蚀）、判据与实测阈值
  建模错误记录.md      累计踩坑（坐标约定/读图/工具/CAXA 桥）
  交接总结-给1214.md   上一轮重写交接（技术路线/要求/案例）
  架构.md              本实现的模块图、数据流、扩展点、schema
fixtures/            三个真实图纸 + 对应 spec（回归测试用：摇臂 / 轴承支座 / 齿轮泵体）
src/
  core/              基础设施：图像读写、光栅画布、二值掩膜算子（与业务无关）
  io/                输入层：图纸文件 → 墨迹掩膜（光栅已实现；DXF 为扩展点）
  reading/           读图（重点）
    lines.js         国标线宽分离（粗细线，倒角距离变换+局部最大值，安全退回）
    views.js         视图切分（填充+腐蚀）、逐视图剪影（粗细分离健康检查）
    classify.js      视角色彩/三视图配对（第一角/第三角，尺寸软约束+位置硬约束）
    section.js       剖视检测（斜向段密度 + 方向不对称 + 平行线数/等距性）
    circles.js       圆检测（切向投票 + 亚像素精修 + 同心圆分组 + 圆内墨迹校验）
    annotations.js   标注统计（细线中的文字块/长直线，启发式）
    scale.js         比例标定（--scale / --len）
    draw.js          诊断图（视图框/圆/图例）
    index.js         readDrawing() 总入口 + 序列化
  model/             三维重建（spec 堆叠基线）
    spec.js          spec 校验与特征类型表
    voxel.js         体素化：base（剪影/矩形）+ 特征（±圆柱/±盒/多边形拉伸/槽/拱板）
    mesh.js          体素 → 合并四边形网格 → OBJ
  render/iso.js      等轴测渲染（正交投影 + z-buffer + 扫描线填充）
  output/            交付物写出（reading.json/png、model.json、model.obj、prompt.md、caxa-guide.md）
  adapters/caxa/     CAXA 适配层（接口占位；真正可用的 COM 接入见 caxa-com/）
  cli/index.js       命令行（read / build）
  index.js           公共 API
caxa-com/            独立的 CAXA 3D 2024 COM 接入层（源码、C# 宿主、离线测试、MCP 运行副本）
test/run.js          回归测试（node:assert，无测试框架依赖）
out/                 输出目录（可删）
```

## CAXA 3D 实体建模（可选，独立层）

`caxa-com/` 复用主库的读图 + 建模结果，再通过 COM 驱动 CAXA 3D 2024 真正建出实体、校验包围盒、保存 `.ics` 并截图。它需要 Windows、本机安装 CAXA 3D 2024 与 .NET Framework 4.x。

公开仓库不提交 CAXA 自带的 `interop.ICApiIronCAD.dll`、编译好的 `CaxaComHost.exe` 以及桥接插件 DLL；克隆后先在本机生成：

```bat
cd caxa-com
node scripts\build-host.js          :: 从本机 CAXA 目录复制 interop 并编译 bin\CaxaComHost.exe
node src\cli.js build ..\fixtures\rocker-arm.jpg --spec ..\fixtures\rocker-arm.spec.json -o out\rocker-com --res 200
node test\offline.js                :: 离线单测（11 项，不需要 CAXA）
```

CAXA COM 的详细能力矩阵、已知限制（仅支持沿 Z 的拉伸、轴测校验基准等）见 [`caxa-com/README.md`](caxa-com/README.md)。`caxa-com/mcp-runtime/` 是旧 `caxa-dsh` 的 15 个 `caxa_*` MCP 工具运行副本，它和 COM 接入层是两条独立通道。

## 本轮读图做了哪些优化

| 问题 | 旧做法 | 现在 |
| --- | --- | --- |
| 剖面线判据被 45° 粗斜边/圆弧误触发 | 全墨迹统计 45°/135° 段 | 优先用**细线掩膜**（GB 里剖面线是细实线）+ 兜底全墨迹更严阈值；另加"平行线数 ≥4、间距等距"校验；长段按 maxLen 切段 |
| 同心圆只检出一个（外圈被"圆内空白"否掉） | 圆内墨迹占比 >0.15 即丢弃 | 同心分组：内部墨迹若能由同组更小圆环解释则保留 |
| 细线 CAD 图粗细分离后轮廓不闭合导致剪影塌陷 | 直接用粗线剪影 | 健康检查：粗线剪影面积 < 55% 全墨迹剪影时**退回全墨迹**并告警 |
| 视图配对对尺寸标注敏感 | 要求宽/高误差 ≤18% | 位置/对齐为硬约束、尺寸误差为软约束（细线 CAD 图视图框会被尺寸线撑大） |
| 只有主+左视图（无俯视图）、中间带 A-A 剖视 | 只配主+俯，剖视块被当成主视图/侧视图 | 配对支持**主+左**；剖视块（剖面线判定）不参与外形视图配对；主视图取最左等高候选（避免把 A-A 当主视图） |
| 视图被中心线粘连 | — | 填充 + 腐蚀 + 连通域；另用墨迹连通域兜底补回"不闭合块"（如只画三边的 A-A）进 extras |
| 剖视误判 | — | 剖视类型 full/half/local 与证据（runs/perK/asym/lines/regular）写进 JSON |
| 虚线/点画线被当成实体结构、轴线处结构线被误删 | 无区分 | `reading/brokenLines.js` 识别“等距断续短划”；贴着**过圆心的轴线 / 视图对称线**的归为中心线（只定位，不当结构）；**圆环带±2.5px 内的墨迹一律保护为结构线**，不计入断线；圆检测改用“**环连续性**（整圈无缺口）+实线支撑”验证，不依赖噪声断线掩膜，避免把正常结构线（孔/轴圆周）干掉 |
已知盲区（继承规范）：不画剖面线的剖视图（仅标 A—A）无法检出（会进 extras 并告警）；虚线/点画线/波浪线未单独分类（标注统计为启发式）；无 OCR（尺寸数字不提取，比例靠 `--scale/--len`）。

## 输出物

| 命令 | 文件 |
| --- | --- |
| `read` | `reading.json`（视图/剪影/剖视/圆/标注/比例/诊断）、`reading.png`（诊断图） |
| `build` | `model.json`、`model.obj`、`axonometric.png`、`prompt.md`、`caxa-guide.md`（CAXA 3D 建模指导）+ `reading.json/png` |

## 实例

- **摇臂** `fixtures/rocker-arm.jpg`：主视图+A-A 剖视+俯视图（无侧视图，1px=1mm）。读图结果：主+俯配对（pair），A-A 块进 extras，俯视图 4 个同心/圆特征（Ø174/118/80 同心 + Ø66），无剖视误判。`--spec` 建出 472×255×113。
- **轴承支座** `fixtures/bearing-support.jpg`：主/俯/左三视图（细线 CAD 图，含尺寸标注）。读图结果：triple 配对成功；`--box top=57,532,307,718 --len top.w=62` 后建出 62×46.2×45。
- **齿轮泵体** `fixtures/gear-pump-body.png`：主+侧视图（A-A 全剖与局部剖进 extras）。`--spec` 为示意模型 v2（22 个特征），尺寸与细节仍需人工核验。

详见 `docs/架构.md`。
