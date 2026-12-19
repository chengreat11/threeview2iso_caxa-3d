# caxa-kit — CAXA 3D 快速建模/校验模板

把「启动 CAXA → 建模 → 截图 → 保存 → 重开校验 → 剖面图」压缩成一条命令。
本次 T 型槽座从原来约 17 分钟的手工往返，降到 **全量 62 秒 / 迭代 24 秒**。

## 快速开始

```bash
# 1) 工具链自检（约 6–8 秒）：Z 偏移块、布尔、截图、保存一次跑通
node caxa-kit/preflight.mjs

# 2) 全量构建 + 6 张视图 + 剖面 + 重开校验（本次实测 62 秒）
node caxa-kit/run.mjs caxa-kit/specs/t-slot-base.json

# 3) 改尺寸时的快速迭代：不出主视图，只做建模+保存+重开+剖面（约 24 秒）
node caxa-kit/run.mjs caxa-kit/specs/t-slot-base.json --no-captures

# 4) 你已经手动开着 CAXA 时：在独立的新 CAXA 实例里建模，不碰你正在编辑的实例
node caxa-kit/run.mjs caxa-kit/specs/t-slot-base.json --dedicated --no-captures
```

产物在 `spec.outDir` 指定的目录（本例 `caxa-kit/out/t-slot-base/`）：
`.ics` 模型、`.stp`、`iso/top/front/left/right/section.png`、`run.log`（含各阶段耗时）。

根目录的交付文件仍是手工流程验证过的版本：
`T-slot-base.ics`、`T-slot-base-preview.png`、`T-slot-base.step`。

## 实测耗时

| 阶段 | 全量 (s) | `--no-captures` (s) |
|---|---|---|
| 启动并连接 CAXA | 5.0 | 5.0 |
| 建模（15 步布尔） | 8.1 | 8.3 |
| 截图（6 张） | 42.6 | 0.1 |
| 保存 .ics | 1.9 | 4.1 |
| 重开回读校验 | 0.7 | 2.3 |
| 剖面截图 | 3.2 | 3.3 |
| **合计** | **62.1** | **23.7** |

截图是最大头（CAXA 每次 `ExportImage` 约 6–8 秒）：日常调尺寸用 `--no-captures`，交付前再跑全量。
其余时间基本是 CAXA 启动/COM 初始化的固定开销。

## 与手动 CAXA 并行：`--dedicated`

- 不加 `--dedicated`：检测到任何 `IRONCAD.exe` 在运行就拒绝启动（退出码 2），保护手工工程。
- 加 `--dedicated`：先记录现有 CAXA 进程 PID，再连接/启动自动化实例；确认 COM 拿到的 PID
  **不在**预先存在的 PID 列表里（即确实是新开实例）后才开始建模；结束/失败时只结束这个
  自己的 PID。若 COM 意外连到了已有实例，直接中止并保持它原样，不做任何关闭操作。
- 已实测：先启动一个模拟“手动 CAXA”（pid 6116），再运行
  `run.mjs ... --dedicated --no-captures`，新实例 pid 为 30148；结束后 30148 消失，
  6116 仍存活且响应，模型包围盒校验 PASS。
- 建议：并行时把 spec 的 `out/outDir` 指向独立文件（不要和手动打开的文件同名）；
  不想看到新窗口可设 `"visible": false`（启动瞬间仍可能短暂抢一下焦点）；
  两个 CAXA 实例同时运行会占用双份内存。

## spec 格式（单位全部为 mm）

见 `caxa-kit/specs/t-slot-base.json`，结构：

```jsonc
{
  "name": "T型槽座",
  "out": "caxa-kit/out/t-slot-base/T-slot-base-model.ics",
  "outDir": "caxa-kit/out/t-slot-base",
  "exportStep": "T_slot_base",
  "tolerance": 0.02,
  "smooth": 30, "maxEdge": 0.0005,
  "expect": { "min": [0,-100,0], "max": [200,100,71], "size": [200,200,71] },
  "steps": [
    { "op": "base",  "shape": { "type": "block", "x": [0,200], "y": [-60,60], "z": [0,35] } },
    { "op": "union", "shape": { "type": "block", "x": [166,200], "y": [-60,60], "z": [30,43] } },
    { "op": "union", "shape": { "type": "cylinder", "r": 20, "h": 20, "base": [110,80,0], "axis": [0,0,1] } },
    { "op": "cut",   "shape": { "type": "cylinder", "r": 9, "h": 19.3, "base": [-1,0,18], "axis": [1,0,0] } }
  ],
  "captures": [
    { "name": "iso", "size": [1600,1150], "dir": [0.62,0.68,-0.42], "up": [0,0,1],
      "pos": [-220,-260,230], "center": [100,0,32] }
  ],
  "section": {
    "axis": "y", "keep": "positive", "at": 0,
    "cam": { "name": "section", "dir": [0,1,0], "up": [0,0,1],
             "pos": [100,-500,35.5], "center": [100,0,35.5], "size": [1600,900] }
  }
}
```

- `shape.type`: `block`（`x/y/z` 为 `[min,max]` 区间）或 `cylinder`（`r/h/base/axis`）。
- `op`: 第一步 `base`，之后 `union` / `cut`（按顺序执行，先并后切最稳）。
- `expect`: 必填，构建后和重开后各校验一次，超差直接非零退出。
- `section`: 可选；在「重开校验用的副本」上切掉半个零件出剖面，**不回写 .ics**。
- `captures`: 可选；相机 `pos/center` 用 mm，`dir/up` 是方向向量。

## 内置的防坑措施

1. **绕开 MCP `caxa_block` 的 z 偏移 bug**：模板直接走 `CaxaNativeHost`，`z1` 偏移正确。
2. **宿主复制到 `%TEMP%\caxa-kit-host` 再运行**：避免工作区 Low integrity 导致 COM 连接失败。
3. **BMP→PNG 用纯 JS**（`lib/png.mjs`），不依赖 Python/Pillow。
4. **保存先写 `_stage/` 再复制字节到目标路径**：CAXA 会一直占用最后保存的文件，直接存目标会让下一次运行覆盖失败；现在交付文件永远不被 CAXA 锁定。
5. **重开校验用 `_verify/` 下的副本**：校验真实落盘字节，同时不占用交付文件。
6. **每次运行结束强制结束自己启动的 CAXA 进程**：连续跑多次不会堆积 `IRONCAD.exe` 进程。
   若检测到已有 CAXA 在运行，默认直接拒绝启动（退出码 2），避免误杀你正在编辑的工程；
   确认可接管时用 `CAXA_KIT_ALLOW_RUNNING=1 node caxa-kit/run.mjs ...`（结束后该实例会被关闭）。
   需要并行时用 `--dedicated`：只结束自己新开的那个实例，已有实例不受影响。
7. **目标被占用时自动改用 `-v2/-v3`**，不会在最后一步白干；并在日志里提示。
8. **重开 + 包围盒双重校验 + 非零退出码**，适合脚本/自动化里直接用。

## 注意与边界

- 模板会自行拉起并在结束时结束 CAXA 实例；检测到已有 CAXA 进程时默认拒绝运行，保护你手头的工程。
- `_stage/`、`_verify/` 每次运行会留一份 12–19 MB 快照；CAXA 关闭后可安全删除。
- 目前只支持 `block` 和 `cylinder` 两种基本体（圆角、T 槽都可以用它们组合/切除）。
  真圆角（R10 等）和真实螺纹牙型尚未纳入 spec；若需要，可在此模板上增加 `prism/eprofile` 步骤或后续装配套标准件。
- `--no-captures` 跳过的是 `captures` 列表；`section` 仍会出一张图（约 3 秒），用于快速确认内部孔槽。
