@echo off
rem 必须以 bin 为工作目录启动，CAXA 才会加载 DshShim.dll 进程内桥接插件
cd /d "D:\Program Files\CAXA\CAXA 3D\2024\bin"
start "" "D:\Program Files\CAXA\CAXA 3D\2024\bin\ironcad.exe"
