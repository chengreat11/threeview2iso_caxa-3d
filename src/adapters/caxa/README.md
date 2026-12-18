# CAXA 3D COM 适配层（主库实现）

本目录是真实的 CAXA COM 适配器，输入是规范化特征 IR（`src/model/ir.js`）；spec 的二维坐标已在
`src/model/planner.js` 换算成模型坐标，这里不再做任何坐标换算。

## 文件

| 文件 | 作用 |
| --- | --- |
| `capabilities.js` | 后端能力表（唯一事实来源）：盒体/圆柱/沿 Z 的 prism 支持；沿 X/Y 的 prism 不支持，并给出来源与替代方案 |
| `recipe.js` | IR 特征 → CAXA 操作描述符（block / cylinder / prism）；`translateFeature` 是旧 spec 特征接口的兼容包装 |
| `comClient.js` | 与 `caxa-com/bin/CaxaComHost.exe` 的 JSON-lines RPC；宿主与 interop DLL 复制到 `%TEMP%` 后启动 |
| `png.js` | BMP → PNG（CAXA ExportImage 实际输出 BMP） |
| `index.js` | 适配器会话接口与 `buildModel` / `preflightModel` / `resolveModelIR` |

## 使用

```js
import { createCaxaAdapter, caxaCapabilities, preflightModel } from './src/adapters/caxa/index.js';
import { preflightIR } from './src/model/ir.js';

// 启动 CAXA 之前预检（纯计算）
const { ir, preflight } = preflightModel(model, { dims });
if (!preflight.ok) throw new Error('当前 CAXA 后端不支持：' + preflight.unsupported.map((u) => u.id).join(','));

const caxa = createCaxaAdapter({ visible: true });
await caxa.connect();
await caxa.newScene();
const report = await caxa.buildModel(model, { ir, expectedBBox });
await caxa.save('out/part.ics');
await caxa.capture('out/iso.png');
await caxa.close();
```

命令行入口已收拢到主库：`tvi caxa build <图纸> --spec <spec.json>`、`tvi caxa status`。
旧的 `node caxa-com/src/cli.js build ...` 仍可用，内部转发到主 CLI。

## 能力预检

`preflightIR(ir, caxaCapabilities)` 会一次性列出全部不支持的特征（id、形状、原因、替代方案），
CLI 在 `adapter.connect()` 之前调用它；只有显式加 `--allow-partial` 才会跳过并继续（最终校验判 FAIL）。

## 已知限制（与 capabilities.js 同步）

- `IZProfile` 固定在 XY 平面、`CreateExtrudeFeature` 只沿 Z 拉伸 → 沿 X/Y 的 prism 不支持；
  可用大半径圆柱近似斜面（弦高 ≈ L²/(8R)）、手工在 CAXA 中画 YZ/XZ 轮廓拉伸，或后续扩展 sweep。
- 圆柱只支持轴对齐（X/Y/Z）。
- 带圆弧的轮廓由 planner 离散成点列，规避 CAXA `CreateArc` 卡死。
- 长方体 z 偏移用“建 0~z2 再切 0~z1”处理；保存时使用带版本号的新文件名。
