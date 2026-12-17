# CAXA 3D 适配层（COM 待接入）

上层（`src/output` 的 recipe）不关心 CAXA；本目录负责把 recipe 翻成 CAXA 操作。

## 接口（`index.js` 已占位）

```js
const caxa = createCaxaAdapter({ visible: true });
await caxa.connect();
await caxa.newScene();
for (const step of recipe) await caxa.applyStep(step);  // extrude_profile / boss / bore / add_prism / cut_box …
await caxa.measure();            // 回读包围盒校验
await caxa.save('out/part-v1.ics');
await caxa.capture('out/iso.png');
await caxa.close();
```

`recipe` 步骤结构见 `src/output/index.js::buildRecipe`：`{ op, desc, params }`，`params` 就是 spec 特征。

## 接入方式（建议）

- Windows 上 CAXA 3D 提供 COM 自动化接口：Node 侧可用 `winax`/`win32ole`，或让 PowerShell 用 `New-Object -ComObject ...` 调用；适配层内部封装即可，对外只暴露上面的方法。
- 常用能力与 recipe 的对应：

| recipe op | CAXA 操作 |
| --- | --- |
| `extrude_profile` | 草图（剪影多边形/矩形）→ 拉伸 baseTop |
| `boss`（Z 圆柱） | 圆柱/旋转，z 区间 |
| `boss`（水平圆柱） | 圆柱沿 X/Y，axisLine |
| `bore` | 圆柱布尔减 |
| `add_box / cut_box` | 长方体（加/减） |
| `add_prism / cut_prism` | 草图多边形沿轴拉伸（加/减） |
| `cut_slot` | U 型槽：矩形 + 端头圆柱 或一次草图拉伸减 |
| `add_arch` | 立板 + 顶部半圆 |

## 历史踩坑（adapter 必须兜住）

1. **块/长方体的 z 偏移可能被忽略**：需要 z1 偏移时先用"建 0~H 再切底"的规避，或改用圆柱（pz 生效）。
2. **带圆弧的拉伸轮廓会让 CAXA 卡死**：圆/圆角一律先离散成点列（弦高 < 0.01mm）再拉伸；卡死后只能重启 CAXA，场景会丢。
3. **另存同名文件**可能弹"是否覆盖"模态框卡住主线程：改用带版本号的新文件名，或先删除旧文件。
4. **布尔后必须回读 bbox**（measure/verify），不要只信调用返回；布尔方向（unite/subtract）与目标/工具序号要逐步确认。
5. 桥只支持沿 Z 的正向拉伸；沿 X/Y 的板用"大半径圆柱当平面切斜边"或后续改为导入 DXF/STEP 再布尔。

（以上均来自上一轮在 CAXA 2004/2024 系列上通过 MCP 桥实测的教训，迁移自 `docs/建模错误记录.md` G 组。）
