# bridge 备份

这些文件从当前 CAXA 3D 2024 安装目录和 caxa-dsh 源码复制，归档 caxa-dsh 后如需恢复桥接：

- 生效插件：`D:\Program Files\CAXA\CAXA 3D\2024\bin\DshShim.dll`、`DshBridge.dll`
- 加载配置：`D:\Program Files\CAXA\CAXA 3D\2024\Config\Ironcad.Addin.config`
- 插件在 CAXA bin 目录内自包含，不依赖 caxa-dsh 文件夹；本备份仅用于重装/恢复。
- 若需卸载桥接插件，使用 CAXA 目录中的正式配置操作，先备份 `Ironcad.Addin.config`，
  不要直接删除 CAXA 自带的 `interop.ICApiIronCAD.dll`。

> 公开仓库只保留本目录的 `DshNative.cpp`、`install.ps1`、`uninstall.ps1` 与说明文档；
> `DshShim.dll`、`DshBridge.dll` 是 CAXA 插件二进制，未随仓库分发。
> 需要恢复时，请先从本机 CAXA 安装目录或私有备份把两个 DLL 拷回本目录，再运行 `install.ps1`。
