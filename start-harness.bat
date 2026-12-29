@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || (pause & exit /b 1)
for /f "tokens=2 delims=:" %%C in ('chcp') do set "oldcp=%%C"
chcp 65001 >nul

for %%T in (node.exe npm.cmd cargo.exe) do (
    where.exe %%T >nul 2>&1 || (
        echo 未找到 %%T，请按 README.md 安装开发环境并检查 PATH。
        goto :finish
    )
)

if exist "node_modules\.bin\tauri.cmd" if exist "node_modules\.bin\vite.cmd" if exist "node_modules\zod\package.json" if exist "node_modules\@codemirror\lang-rust\package.json" goto :launch
echo 正在安装工作台依赖，请稍候...
call npm.cmd ci
if errorlevel 1 goto :finish

:launch
echo 正在启动 Bevy Harness，运行期间请保留此窗口。
call npm.cmd run desktop

:finish
set "result=%errorlevel%"
if not "%result%"=="0" pause
if defined oldcp chcp %oldcp% >nul
popd
exit /b %result%
