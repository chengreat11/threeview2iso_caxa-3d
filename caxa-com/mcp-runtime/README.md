# caxa-mcp-runtime（归档 caxa-dsh 后的稳定运行目录）

本目录是从 `caxa-dsh` 抽出的 **caxa-native MCP 服务 + 依赖库** 副本，用来在归档/移走
`C:\Users\MR\Desktop\caxa-dsh` 后继续提供 `caxa_*` 15 个 MCP 工具和进程内桥接。

## 内容

- `mcp/caxa-native-mcp.js`：DSH 的 `caxa-native` MCP 服务入口（stdio JSON-RPC）
- `lib/`：MCP 需要的最小依赖（`png.js` / `dxf.js` / `pipe.js`）
- `bridge-backup/`：原生源码 `DshNative.cpp`、安装/卸载脚本与说明；`DshShim.dll`、`DshBridge.dll`
  等 CAXA 插件二进制不入公开仓库，恢复时从本机 CAXA 安装目录或私有备份取回
- `launch-caxa.cmd`：手动以 bin 为工作目录启动 CAXA 的快捷脚本
- `package.json`：`type: commonjs`，保证主仓库 `2t3` 是 ESM 时这里的 `.js` 仍按 CJS 加载

## 运行依赖

- CAXA 进程内插件仍安装在 `D:\Program Files\CAXA\CAXA 3D\2024\bin\DshShim.dll`，
  并由 `...\Config\Ironcad.Addin.config` 加载；**与 caxa-dsh 文件夹位置无关**。
- 管道名文件在 `%TEMP%\caxa-dsh-bridge.txt`，默认 `\\.\pipe\caxa-dsh-bridge`。
- DSH 配置：`%USERPROFILE%\.dsh\profiles\web\cordis.patch.yml` 的
  `mcp-caxa-native` 条目已指向
  `C:\Users\MR\Desktop\2t3\caxa-com\mcp-runtime\mcp\caxa-native-mcp.js`。

## 验证

```bat
:: 在 DSH 里（重启 DSH 后）：
caxa_status
caxa_launch
caxa_new_scene
```

当前会话内已用独立脚本验证：新 MCP 入口能 `initialize`、列出 15 个工具，
并通过 `caxa_launch → caxa_status(bridge=up) → caxa_new_scene → caxa_block →
caxa_measure(size=100,50,20)`。

> 注意：修改 `mcp/caxa-native-mcp.js` 后需要重启 DSH 才会重新加载。
