# caxa-com — CAXA 3D COM 宿主与兼容入口

> 现状（2026-12）：CAXA COM 适配器已并入主库 `src/adapters/caxa/`（能力表、IR→描述符翻译、
> ComClient、`buildModel`、`preflightModel`）；本目录保留 **C# STA 宿主**（`host/` + `bin/`）、
> 宿主编译脚本、离线/冒烟测试、MCP 运行副本，以及旧导入路径/旧 CLI 的兼容包装。
> 新代码请使用 `tvi caxa build|status` 或从 `src/adapters/caxa/index.js` 导入。

> 目标：把 2t3 的 `model.json / recipe` 通过 **CAXA 3D 2024 的 COM 自动化接口（ICAPI）**
> 真正建成实体、回读包围盒校验、保存 `.ics` 并出预览图。
> **2t3 主体（`src/`、`test/`、`fixtures/`、`docs/`）一行未改**；所有新增内容都在本目录。
>
> 另行保留了旧 `caxa-dsh` 的 MCP 运行副本：`mcp-runtime/`（归档 caxa-dsh 后，
> DSH 的 `caxa_*` 15 个 MCP 工具与进程内桥接仍可继续使用，见 `mcp-runtime/README.md`）。
>
> **公开仓库说明**：`bin/CaxaComHost.exe`、`bin/interop.ICApiIronCAD.dll`、`mcp-runtime/bridge-backup/*.dll`
> 与 `out/` 均不入库。克隆后在本机（已装 CAXA 3D 2024）执行 `node scripts/build-host.js` 重新生成宿主，
> 桥接插件 DLL 请从本机 CAXA 安装目录或私有备份取回。

## 1. 先学习了 caxa-dsh 的哪些教训

从 `C:\Users\MR\Desktop\caxa-dsh` 的 README / docs / 源码里吸取的（已在本实现中规避）：

1. **进程外 COM 曾失败在类型库未注册**（`TYPE_E_LIBNOTREGISTERED`）：本机
   `ICApiIronCAD.tlb`（LIBID `{0C40AF17-BFB7-4746-B9E6-AE387A3FDDEF}`，版本 `1a.0`）与
   `ICApiFoundation.tlb` 现已注册；但 **PowerShell/脚本用纯 `IDispatch` 访问仍可能报错**。
   本实现改用 CAXA 自带的 **`interop.ICApiIronCAD.dll` 编译期强类型绑定**（C#），
   直接调用 `IZBaseApp / IZSceneDoc / IZPart / IZPartFeatureMgr`，实测跨进程可用。
2. **CAXA 必须以 `bin` 为工作目录启动**（否则插件/配置加载异常）：宿主自动以
   `D:\Program Files\CAXA\CAXA 3D\2024\bin` 为 WorkingDirectory 启动 `IRONCAD.exe /Automation`，
   再附着 COM；也支持 `CAXA_BIN` 环境变量覆盖路径。
3. **命令必须跑在 STA/UI 线程**：宿主 `[STAThread]` 单线程顺序执行全部 COM 调用，不跨套间。
4. **`caxa_block` 的 `z1` 偏移不可靠**：宿主不直接依赖它——先按 `0..zTop` 建块，再减掉
   `0..z0` 的块得到 `[z0,z1]`；对 z 有偏移的 prism 也用同一“先建后切”策略。
5. **带圆弧的拉伸轮廓会卡死 CAXA**：本实现只用 `CreateLine` 点列；圆/圆弧由 2t3 的顶点离散
   或剪影边界追踪得到，避免 `CreateArc`（沿用 caxa-dsh 的结论）。
6. **另存同名文件会弹覆盖确认框**：`save` 默认写入带版本号的新文件名（`part-v2.ics`…），
   宿主写盘前会删除旧文件并用 `SaveAs(..., overwrite=true)`；CLI 输出目录只给自己用。
7. **每次布尔后回读包围盒**：每步后都 `GetActiveBodies → GetBoundingBox`，最终用 2t3
   `model.obj` 的**紧包围盒**做校验（见第 6 节：`model.json` 的 dims 是视图/体素网格包络）。
8. **`IZPart::GetBody` 会崩、`blend/chamfer` 不可用**：不使用这些接口，只用
   `GetActiveBodies(forceLoad=true)` 取 body。
9. **`ExportImage` 即使路径写 `.png` 实际输出 BMP**：Node 侧用 `lib/png.js`（移植自
   caxa-dsh）把 BMP 转成真 PNG。
10. **DSH workspace-write 沙箱会禁止 Node 子进程/命名管道**：COM 接入需要从普通终端运行
    `node ...`（当前会话已切到完整权限，可直接跑）。

### 本次新发现的两个关键坑

- **工作区目录被标了 Low 完整性标签时，放在里面的 exe 以 Low 完整性运行，
  无法激活 Medium 完整性的 CAXA COM 服务器**（`80080005 CO_E_SERVER_EXEC_FAILURE`）。
  本实现的规避：`comClient.js` 启动前把 `CaxaComHost.exe` 与 `interop.ICApiIronCAD.dll`
  复制到 `%TEMP%\caxa-com-host\`（Medium 完整性）后再执行，不改动工作区 ACL。
- **CAXA 只能附着到 `/Automation` 实例**：若用户已手动开着普通 CAXA，COM 激活可能失败
  并返回 `80080005`；先关闭已开的 CAXA，或让本工具自动拉起 `/Automation` 实例。

## 2. 架构

```
2t3（只读复用）                          caxa-com
  fixtures 图 + spec                      src/cli.js  build 命令
     │ readDrawing / buildFromSpec           │
     ├─ reading.json / model.obj / model.json
     │                                       ▼
     └─ 俯视剪影 ── outline.js ──► 闭合轮廓  recipe.js（坐标换算 + 特征翻译）
                                             │
                                      adapter.js（connect/newScene/applyStep/
                                       measure/save/capture/buildModel）
                                             │ JSON-lines (stdin/stdout)
                                      comClient.js（复制宿主到 %TEMP% 后 spawn）
                                             │
                                      bin/CaxaComHost.exe（C#，STA）
                                        │ interop.ICApiIronCAD.dll（强类型 COM RCW）
                                        ▼
                                  CAXA 3D 2024（IRONCAD.Application.26.0）
```

## 3. 用法

前置：本机有 CAXA 3D 2024、.NET Framework 4.x（`csc.exe`）。`bin/` 下的编译产物不随公开仓库分发，
克隆后必须先在本机生成宿主（脚本会从 CAXA 安装目录复制 interop DLL 再用 `csc.exe` 编译）：

```bat
cd C:\Users\MR\Desktop\2t3\caxa-com
node scripts\\build-host.js
```

一键跑 2t3 读图 → CAXA COM 建模 → 校验 → 存盘/截图：

```bat
cd C:\Users\MR\Desktop\2t3
node caxa-com\src\cli.js build fixtures\rocker-arm.jpg ^
  --spec fixtures\rocker-arm.spec.json ^
  -o caxa-com\out\rocker-com --res 200
```

参数（`--box/--len/--scale/--third-angle/--res` 与 tvi 一致）：

- `--allow-partial`：跳过 COM 层暂不支持的 feature 并继续（结果会标 FAIL，不会静默算通过）
- `--tolerance <mm>`：包围盒校验容差，默认 `1.0`
- `--no-visible`：新建隐藏场景（不弹 CAXA 窗口）
- `--keep-open`：结束后不关闭 CAXA
- `--debug`：打印宿主调试信息

其他：

```bat
node caxa-com\src\cli.js host-status      :: 检查 COM 连接与场景状态
node caxa-com\test\offline.js             :: 离线单测（无需 CAXA）
node caxa-com\test\com-smoke.js           :: 真实 CAXA COM 冒烟测试
```

Node API（与 2t3 占位接口 `connect/newScene/applyStep/measure/save/capture/close` 对齐）：

```js
import { createCaxaAdapter } from './caxa-com/src/adapter.js';
const caxa = createCaxaAdapter({ visible: false });
await caxa.connect();
await caxa.newScene();
caxa.setContext({ dims: { X: 100, Y: 50, Z: 60 } });
await caxa.applyStep({ op: 'add_box', params: { type: 'add_box', x: [0,100], y: [0,50], z: [0,20] } });
await caxa.applyStep({ op: 'boss', params: { type: 'boss', at: [50,25], d: 30, z: [0,60] } });
console.log(await caxa.measure());
await caxa.save('out/part.ics');
await caxa.capture('out/iso.png');
await caxa.close();
```

## 4. 能力矩阵（COM 适配层当前实现）

| 2t3 特征 / 能力 | 实现 | 说明 |
| --- | --- | --- |
| `baseProfile: rect` 底板拉伸 | ✅ | 矩形草图 → `CreateExtrudeFeature` |
| `baseProfile: silhouette` 底板 | ✅ | 俯视剪影掩膜 → 像素边界追踪 → 闭合轮廓（可多环）→ 点列拉伸 |
| `add_prism` / `cut_prism`（axis=Z） | ✅ | 点列轮廓；z0>0 用“先拉伸 0..z1，再切 0..z0” |
| `add_prism` / `cut_prism`（axis=X/Y） | ❌ 明确报错 | `IZProfile` 固定在 XY 平面，ICAPI 无草图平面/旋转接口；`--allow-partial` 可跳过 |
| `boss` / `bore`（Z / X / Y 任意轴） | ✅ | `CreateCylinder(r,h,axisPt,axisVec)` + 布尔 |
| `add_box` / `cut_box` | ✅ | 宿主处理 z0 偏移 |
| `cut_slot` | ✅ | 生成 U 型槽点列轮廓 → Z 向拉伸切除 |
| `add_arch` | ❌ 明确报错 | 沿 Y 向拉伸，同上受草图平面限制 |
| 测量 / 包围盒校验 / 保存 / 截图 | ✅ | 每步回读；最终对 `model.obj` 紧包围盒校验 |
| `spin` / `sphere` / `block` / `cylinder` / `prism` / `boolean` 底层命令 | ✅ | 宿主暴露通用协议，后续可扩展 |

## 5. 文件

```
caxa-com/
  README.md
  package.json
  scripts/build-host.js       编译 C# 宿主（csc + 复制 interop DLL）
  host/CaxaComHost.cs         STA COM 宿主，JSON-lines 协议
  bin/CaxaComHost.exe         本机生成（不入库）：已编译宿主
  bin/interop.ICApiIronCAD.dll  本机生成（不入库）：来自 CAXA 安装目录的互操作程序集
  lib/png.js                  BMP→PNG / PNG 编码
  src/comClient.js            子进程 RPC 客户端（自动复制到 %TEMP% 规避 Low 完整性）
  src/adapter.js              2t3 适配层接口实现 + buildModel
  src/recipe.js               特征 → CAXA 操作翻译（坐标换算只在这里做一次）
  src/outline.js              俯视剪影 → 闭合轮廓
  src/cli.js                  独立 CLI（build / host-status）
  test/offline.js             离线单测
  test/com-smoke.js           真实 CAXA 冒烟测试
  mcp-runtime/                旧 caxa-dsh 的 MCP 15 工具运行副本（独立于归档目录）
  out/rocker-com/             摇臂 fixture 的实测产物（ics / png / 报告 / 2t3 中间文件）
```

## 6. 实测结果（本机 CAXA 3D 2024 / IronCAD 26.0）

`fixtures/rocker-arm.jpg + rocker-arm.spec.json` 全链路通过：

- 8 步：剪影底板 → `cut_box` → 斜臂 `add_prism` → 圆头 `boss` → 中心凸台 `boss` →
  沉孔 `bore` → 中心通孔 `bore` → 圆头通孔 `bore`，每步回读包围盒，0 条警告。
- 最终 CAXA 实测紧包围盒：`469.70 × 252.00 × 114.00`
  对比 2t3 `model.obj` 顶点包围盒：`469.64 × 252.52 × 113.28`，容差 1.0 → **PASS**。
- 产物：`out/rocker-com/part.ics`（CAXA 原生场景）、`part.png`（真 PNG，1400×1000）、
  `caxa-report.json`（逐步包围盒与校验）。

**关于校验基准的发现**：2t3 `model.json` 的 `dims` 来自俯视剪影包围盒 × 体素网格
（`voxelize` 返回 `nx*step/ny*step/nz*step`），是**包络尺寸**，不一定等于实体实际占据的紧包围盒
（本例 `dims` 为 472×254×113.28，而 cut_box 后的真实实体是 469.70×252×114）。
所以 CLI 用同一份 `model.obj` 的顶点紧包围盒作为校验基准，更严格也更有意义。

## 7. 后续如果要把适配层并回 2t3

无需改本目录之外的文件即可使用；若要让 2t3 的 `src/adapters/caxa/index.js` 直接接线，
只需把 `createCaxaAdapter` 从本目录重新导出（或把 `src/adapter.js / recipe.js / outline.js /
comClient.js / lib/png.js / bin/` 搬进 `src/adapters/caxa/`），并在 `buildFromSpec` 后把
`spec + dims + baseContours + expectedBBox` 传给 `buildModel`。当前按你的要求保持 2t3 主体不动。
