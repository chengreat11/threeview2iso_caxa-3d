# threeview2iso

二维工程图三视图识读 → 半自动体素建模 → 轴测图 / OBJ / 建模任务书；可选通过 COM 驱动 **CAXA 3D 2024** 生成真实实体。

`threeview2iso` 面向机械制图与工程图课程场景：输入带三视图的二维工程图（PNG / JPG），自动完成视图切分、视角色判定、剖视检测、圆特征与比例标定；再结合人工编写的 `spec` 配方做体素堆叠建模，输出 `model.obj`、等轴测图、建模任务书和 CAXA 建模指导。独立的 `caxa-com/` 接入层可进一步把模型通过 CAXA 3D 2024 的 COM 接口真正建成实体，回读包围盒校验，保存 `.ics` 并出预览图。

> 当前版本：`v0.2.0`。以本 README 与源码为准；`docs/交接总结-给1214.md` 是更早重写阶段的归档，里面提到的“118 项测试”和“自动三向求交默认模式”不属于当前版本。

## 当前能力

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 光栅图纸读图 | ✅ | PNG / JPG / JPEG → 灰度、Otsu 二值化、反相与极端分布兜底、贴边图框去除 |
| 线型与视图切分 | ✅ | 国标粗细线分离、断续虚线/点画线识别、填充+腐蚀+连通域切分视图 |
| 视图布局判定 | ✅ | 三视图（`triple`）、主+俯/主+侧（`pair`）、仅俯视（`topOnly`）、手动 `--box`；默认第一角，支持 `--third-angle` |
| 剖视检测 | ✅ | `full` / `half` / `local`；剖视块不参与外形视图配对，进入 `extras` 并告警 |
| 圆特征 | ✅ | 切向投票 + 亚像素精修 + 同心分组；区分轴线/中心线与结构圆环 |
| 标注与比例 | ⚠️ 启发式 | 只统计细线文字块/长直线，不做 OCR；比例靠 `--scale` 或 `--len` 标定 |
| spec 体素堆叠建模 | ✅ | 俯视剪影或矩形底座 + 8 类特征加/减，输出网格与轴测图 |
| 轴测图 / 任务书 | ✅ | 等轴测 z-buffer 渲染、`model.obj`、`prompt.md`、`caxa-guide.md` |
| CAXA 3D COM 接入 | ✅ 独立层 | 位于 `caxa-com/`；仅支持沿 Z 的拉伸，沿 X/Y 的拉伸体与 `add_arch` 不支持 |
| 进程内 CAXA MCP 桥 | ✅ 历史兼容 | `caxa-com/mcp-runtime/` 提供旧 `caxa_*` 15 个 MCP 工具，需本机 CAXA 插件 DLL |
| 自动三向求交/视觉壳重建 | ❌ 未迁移 | 当前 `read` 只输出读图分析；`build` 必须提供 `spec` 与俯视图 |
| DXF / DWG 输入 | ❌ 未实现 | 仅支持 PNG / JPG 光栅图；矢量输入为后续扩展点 |

## 环境与安装

- Node.js ≥ 18（ESM 项目，`"type": "module"`）
- 运行依赖仅 `jpeg-js` 与 `pngjs`，无 Python、浏览器或原生 Node 依赖
- `caxa-com/` 额外需要 Windows、本机安装的 **CAXA 3D 2024** 与 .NET Framework 4.x（`csc.exe`）
- `caxa-com/mcp-runtime/` 额外需要本机 CAXA 中的桥接插件 `DshShim.dll` / `DshBridge.dll`

```bash
npm install
npm test
node src/cli/index.js --help
```

Windows 下也可以用仓库内的 `tvi.cmd`：

```bat
tvi.cmd read fixtures\rocker-arm.jpg -o out\rocker-arm
```

## 快速开始

### 1. 读图（`read`）

```bash
# 摇臂：主 + 俯（A-A 剖视在 extras），无侧视图
node src/cli/index.js read fixtures/rocker-arm.jpg -o out/rocker-arm

# 轴承支座：三视图齐全，并按俯视图宽度 62 mm 标定比例
node src/cli/index.js read fixtures/bearing-support.jpg -o out/bearing-support --len top.w=62

# 齿轮泵体：主 + 侧，A-A 全剖 / 局部剖在 extras
node src/cli/index.js read fixtures/gear-pump-body.png -o out/gear-pump-body

# 只打印 JSON，不写文件
node src/cli/index.js read fixtures/bearing-support.jpg --json
```

读图输出：

- `reading.json`：图纸、线宽、布局、各视图 bbox / 圆 / 剖视 / 轴线、extras、标注统计、断续线、比例与告警
- `reading.png`：诊断图（视图框按角色着色，叠加圆特征与剖视标签）

### 2. 半自动堆叠建模（`build`）

```bash
# 摇臂：俯视剪影底座 + spec 特征
node src/cli/index.js build fixtures/rocker-arm.jpg --spec fixtures/rocker-arm.spec.json \
  -o out/rocker-arm-build --res 200

# 轴承支座：细线 CAD 图，需手动指定俯视图框并按 top.w=62 mm 标定
node src/cli/index.js build fixtures/bearing-support.jpg --spec fixtures/bearing-support.spec.json \
  --box top=57,532,307,718 --len top.w=62 --res 200 -o out/bearing-support-build
```

`build` 要求识别到俯视图，并且需要 `--spec <spec.json>`。齿轮泵体 fixture 没有俯视图，不能直接用 `tvi build`；它是一个按图纸标注整理的“示意模型 v2”，由工具脚本生成：

```bash
node tools/schematic-gear-pump.mjs
```

建模输出：

- `model.json`：尺寸/网格/体积/特征/recipe/诊断信息
- `model.obj`：体素合并后的四边形网格
- `axonometric.png`：等轴测图（可用 `--view iso-x | iso-y | iso-xy` 切换视角）
- `prompt.md`：给建模 AI/人的任务书
- `caxa-guide.md`：CAXA 3D 建模指导（坐标换算、特征表、已知限制与校验清单）
- `reading.json` / `reading.png`：同一次读图的诊断结果

### 3. CAXA 3D 实体建模（可选，`caxa-com`）

`caxa-com/` 是主库之外的独立接入层，不改动 `src/`。它复用主库的读图与建模结果，再通过 COM 驱动 CAXA 3D 2024 建实体、逐步测量、校验最终包围盒，并保存 `.ics` 与 PNG。

公开仓库不提交以下本机生成或 CAXA 专有文件：`caxa-com/bin/`（`CaxaComHost.exe`、`interop.ICApiIronCAD.dll`）、`caxa-com/mcp-runtime/bridge-backup/*.dll`、所有 `out/` 目录。克隆后在本机先生成宿主：

```bat
cd caxa-com
node scripts\build-host.js
node test\offline.js
node src\cli.js build ..\fixtures\rocker-arm.jpg --spec ..\fixtures\rocker-arm.spec.json -o out\rocker-com --res 200
```

`caxa-com` 当前能力：

| 能力 | 状态 |
| --- | --- |
| 底座 `rect` / `silhouette`、Z 向 `add_prism` / `cut_prism`、`add_box` / `cut_box` | ✅ |
| `boss` / `bore`（Z、X、Y 任意轴向）、`cut_slot` | ✅ |
| 每步回读包围盒、最终对 `model.obj` 紧包围盒校验、保存 `.ics`、BMP→PNG 截图 | ✅ |
| 沿 X / Y 轴的 `add_prism` / `cut_prism`、`add_arch` | ❌ 明确报 `UnsupportedFeatureError` |

`--allow-partial` 可跳过不支持的 feature 继续，但结果会判校验失败；其余参数（`--box`、`--len`、`--res`、`--tolerance`、`--no-visible`、`--keep-open` 等）与详细能力矩阵见 [`caxa-com/README.md`](caxa-com/README.md)。

`caxa-com/mcp-runtime/` 是旧 `caxa-dsh` 的 MCP 运行副本（stdio JSON-RPC → 命名管道 `\\.\pipe\caxa-dsh-bridge` → CAXA 进程内桥接），提供 15 个工具：`caxa_status`、`caxa_launch`、`caxa_new_scene`、`caxa_draft`、`caxa_block`、`caxa_cylinder`、`caxa_sphere`、`caxa_prism`、`caxa_spin`、`caxa_holes`、`caxa_boolean`、`caxa_measure`、`caxa_verify`、`caxa_save`、`caxa_capture`。它与 COM 接入层是两条独立通道，说明见 [`caxa-com/mcp-runtime/README.md`](caxa-com/mcp-runtime/README.md)。

## 命令行参数

通用选项：

| 选项 | 适用 | 说明 |
| --- | --- | --- |
| `-o, --out <dir>` | read / build | 输出目录；默认 `out/<图纸名>` |
| `--scale <mm/px>` | read / build | 直接指定比例 |
| `--len <key>=<mm>` | read / build | 用已知长度标定比例；key 可选 `front.w`、`front.h`、`top.w`、`top.h`、`side.w`、`side.h` |
| `--box <role>=x0,y0,x1,y1` | read / build | 手动指定视图框；role 为 `front` / `top` / `side`，可重复 |
| `--third-angle` | read / build | 按第三角投影解析（默认第一角 / GB） |
| `--json` | read | 只输出 `reading.json` 内容，不写文件 |

`build` 额外选项：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `--spec <spec.json>` | 必填 | 建模配方 |
| `--res <n>` | 180 | 体素分辨率（最长边体素数，越大越精细越慢） |
| `--view <iso\|iso-x\|iso-y\|iso-xy>` | `iso` | 轴测视角（镜像 X/Y 侧观察） |
| `--width` / `--height` | 1500 / 1050 | 轴测图输出像素 |

## 工作流程

```text
图纸 (PNG/JPG)
  └─ io/loader.loadSheet
       读图 → 灰度 → Otsu 二值化/兜底/反相 → 去贴边图框
       └─ reading/index.readDrawing
            线宽分离 → 断续线识别 → 视图切分 → 布局配对 → 逐视图剪影
            → 剖视检测 → 圆检测 → 轴线/断续线归类 → 标注统计 → 比例
            ├─→ reading.json + reading.png
            └─→ buildFromSpec
                  ├─ spec.json → normalizeSpec
                  ├─ topView.silhouette + spec.features → voxelize
                  ├─ voxelToMesh → renderIso
                  └─→ model.json / model.obj / axonometric.png / prompt.md / caxa-guide.md

caxa-com（独立层）
  fixtures + spec → buildFromSpec → 剪影轮廓 / OBJ 紧包围盒
                  → ComClient（JSON-lines）→ CaxaComHost.exe（C# STA）
                  → CAXA 3D 2024 COM → 布尔建模 → 每步测量 → 最终校验
                  → part.ics + part.png + caxa-report.json
```

关键设计：

- **读图与建模解耦**：`read` 只负责知道“图上有什么”；`build` 由 `spec` 决定“三维长什么样”。当前版本没有自动三向求交重建。
- **视图框取剪影包围盒**：不是墨迹包围盒，避免中心线/尺寸线把视图框撑大；粗线剪影面积不足全墨迹的 55% 时退回全墨迹并告警。
- **剖视拦截**：带剖面线的视图块不参与外形视图配对，归入 `extras`；缺视图或剖视会给出告警，提示改用 `--spec`。
- **圆环保护**：圆环带 ±2.5px 内的墨迹视为真实结构，不计入断续线；贴中心线的断续线归为中心线，只作定位。
- **体素后处理**：体素只保留暴露面，并做同平面贪心合并成矩形，所以简单立方体会合并成 6 个面。

## 目录结构

```text
.
├─ package.json / package-lock.json      npm 配置与仅有的两个依赖
├─ tvi.cmd                               Windows 下调用 CLI 的包装
├─ README.md
├─ .gitignore
├─ src/                                  主库（ESM）
│  ├─ cli/index.js                       CLI 入口：read / build
│  ├─ index.js                           公共 API
│  ├─ build.js                           读图 → spec → 体素 → 网格 → 轴测 → 交付物
│  ├─ core/                              image.js / raster.js / mask.js
│  ├─ io/loader.js                       图像加载、二值化、去图框
│  ├─ reading/                           lines / brokenLines / views / classify /
│  │                                     section / circles / annotations / scale / draw / index
│  ├─ model/                             spec.js / voxel.js / mesh.js
│  ├─ render/iso.js                      等轴测投影 + z-buffer + 扫描线填充
│  ├─ output/                            index.js / prompt.js / caxaGuide.js
│  └─ adapters/caxa/                     接口占位（尚未接入 caxa-com）
├─ fixtures/                             3 组测试图纸与 spec
│  ├─ rocker-arm.jpg / .spec.json
│  ├─ bearing-support.jpg / .spec.json
│  └─ gear-pump-body.png / .spec.json
├─ test/run.js                           主库回归测试（node:assert）
├─ tools/schematic-gear-pump.mjs         齿轮泵示意 spec 生成与轴测输出
├─ docs/                                 规范、架构、错误记录、历史交接
└─ caxa-com/                             独立 CAXA 3D 2024 COM 接入层
   ├─ host/CaxaComHost.cs                C# STA COM 宿主（JSON-lines 协议）
   ├─ scripts/build-host.js              编译宿主并复制本机 interop DLL
   ├─ src/                               cli / adapter / recipe / outline / comClient
   ├─ lib/png.js                         BMP → PNG
   ├─ test/offline.js / com-smoke.js     离线单测 / 真实 CAXA 冒烟
   └─ mcp-runtime/                       15 个 caxa_* MCP 工具运行副本
```

不进入公开仓库的内容（见 `.gitignore`）：`node_modules/`、`out/`、`caxa-com/out/`、`*.ics`、`/work/`、`caxa-com/bin/`、`caxa-com/mcp-runtime/bridge-backup/*.dll`、`*.exe`、`.env*`、日志。`caxa-com/README.md` 说明了克隆后如何在本机重新生成宿主。

## 坐标约定

- 模型坐标：原点在零件包围盒最小角，**X 向右、Y 向后（俯视图向上）、Z 向上**。
- `spec` 的二维坐标一律使用“俯视图局部坐标”：**x 向右、y 向下**，单位与输出一致（有比例标定时为 mm，否则为 px）。
- 只在体素/网格输出时换算一次：`Y_model = Y_dim − y_top`。
- 第一角画法：俯视图在主视图下方、左视图在主视图右侧；`--third-angle` 时翻转 `topFlipV` / `sideFlipH` 标记。

`spec` 由 [src/model/spec.js](src/model/spec.js) 校验，必须给出 `z.total > 0`，支持 8 类特征：

`boss`、`bore`、`add_box`、`cut_box`、`add_prism`、`cut_prism`、`cut_slot`、`add_arch`。圆柱 `boss` / `bore` 可用 `axis: "X" | "Y"` + `axisLine` 表达水平孔；`add_prism` / `cut_prism` 的 `axis` 可为 `X` / `Y` / `Z`（对应轮廓坐标分别为 `[y,z]` / `[x,z]` / `[x,y]`）。示例见 `fixtures/*.spec.json` 与 [docs/架构.md](docs/架构.md)。

## 测试图纸与实测结果

| 图纸 | 视图构成 | 读图结果 | 建模结果 |
| --- | --- | --- | --- |
| `fixtures/rocker-arm.jpg` | 主视图 + A-A 剖视 + 俯视图（无侧视图，1px=1mm） | `pair`（主+俯）；A-A 块进 `extras`；俯视圆 Ø174/118/80 同心 + Ø66；无剖视误判 | 约 `472 × 254 × 114`（spec：剪影底座 0~54、凸台 0~114、斜臂 48~100） |
| `fixtures/bearing-support.jpg` | 主 / 俯 / 左三视图（细线 CAD 图，带尺寸） | `triple`；`--len top.w=62` 标定；俯视圆 4×Ø8、Ø10、Ø26 | `62 × 46.2 × 45`（spec 几何深 47，俯视框裁掉两端各 0.4） |
| `fixtures/gear-pump-body.png` | 主视图 + 侧视图 + A-A 全剖 + 局部剖（无俯视图） | `pair`（主+侧）；A-A 全剖与局部剖进 `extras` | 不适用 `tvi build`；`tools/schematic-gear-pump.mjs` 生成示意模型 v2：`92.18 × 120 × 117.27`，体积约 `558.9 cm³`，22 个特征，细节待人工核验 |

`caxa-com` 已有实测：摇臂 fixture 在 CAXA 3D 2024 中 8 步建模、0 警告；最终 CAXA 测量包围盒 `469.70 × 252 × 114`，对比 `model.obj` 紧包围盒 `469.64 × 252.52 × 113.28`，容差 1.0 下 **PASS**。`gear-pump-body` 也已有 `out/gear-pump-body-build` 下的 v2 `.ics` 与截图（本地生成，未入库）。

## 测试

```bash
npm test                            # 主库 16 项：掩膜/线宽/剖视/断续线/fixtures 读图/spec/体素网格/build
node caxa-com/test/offline.js       # caxa-com 离线单测 11 项：坐标换算/特征翻译/轮廓/PNG 编码
node caxa-com/test/com-smoke.js     # 真实 CAXA COM 冒烟：需本机 CAXA 3D 2024（会启动 CAXA）
```

- 运行真实 COM 冒烟前不要手动开着 CAXA（或先关闭）；脚本会自动以 CAXA `bin` 为工作目录启动 `/Automation` 实例。
- 当前主库测试与离线单测均通过。真实 COM 测试依赖本机 CAXA 安装，未纳入 `npm test`。

## 已知边界与注意事项

1. **没有自动三维重建**：`read` 只生成读图分析；`build` 必须给 `spec`，且必须有俯视图或 `--box top=`。旧交接文档中的自动视觉壳未迁移。
2. **文档不代表当前行为**：[docs/交接总结-给1214.md](docs/交接总结-给1214.md) 是历史归档；[docs/架构.md](docs/架构.md) 中关于“CAXA COM 适配占位/测试数”的表述早于当前代码，以本 README、源码和 `caxa-com/README.md` 为准。
3. **`model.json` 的 `dims` 是体素包络**：不一定等于实体紧包围盒（例如摇臂为 472×254×113.28 的包络，实际切完是 469.70×252×114）。`caxa-com` 用 `model.obj` 顶点紧包围盒做最终校验。
4. **`cut_prism` 有历史偏移记录**：见 [docs/建模错误记录.md](docs/建模错误记录.md) F2；用于切除时优先改用 `cut_box`，或回投影核验切面位置。
5. **CAXA 接入限制**：`caxa-com` 的 ICAPI 草图平面固定在 XY，沿 X/Y 的 `add_prism` / `cut_prism` 与 `add_arch` 不支持；公开仓库不包含 CAXA 专有 DLL/EXE，需要本机安装 CAXA 3D 2024 后重建。
6. **不做 OCR，也不建螺纹/齿轮/圆角细节**：读图只做细线标注统计；齿轮泵 spec 中的螺纹孔、油口、齿轮腔等均为示意近似。
7. **主库里的 `src/adapters/caxa/` 仍只是接口占位**：实际可用实现在 `caxa-com/`，两者尚未合并。
8. **许可证**：仓库暂未添加 `LICENSE` 文件，默认保留所有权利；如需公开复用，请先补充许可证。

## 文档索引

- [docs/架构.md](docs/架构.md)：分层、数据流、schema、扩展点（部分内容早于 `caxa-com` 落地）
- [docs/国标图线.md](docs/国标图线.md)：线型/线宽与信息等级、粗细分离开关与阈值
- [docs/剖视图识读.md](docs/剖视图识读.md)：剖视检测判据、视图切分与盲区
- [docs/建模错误记录.md](docs/建模错误记录.md)：坐标系、识图、网格、CAXA 桥的踩坑记录
- [docs/交接总结-给1214.md](docs/交接总结-给1214.md)：上一轮重写交接（历史归档）
- [caxa-com/README.md](caxa-com/README.md)：CAXA COM 接入层架构、用法、能力矩阵与限制
- [caxa-com/mcp-runtime/README.md](caxa-com/mcp-runtime/README.md)：旧 `caxa_*` MCP 运行副本说明
