@echo off
chcp 65001 >nul
setlocal

rem ============================================================
rem Start Obsidian with local-only CDP remote debugging enabled
rem Default port: 9222 (override with OBS_DEBUG_PORT env var)
rem ============================================================

if not defined OBS_DEBUG_PORT set "OBS_DEBUG_PORT=9222"
if not defined OBSIDIAN_EXE (
  if exist "%LOCALAPPDATA%\Programs\Obsidian\Obsidian.exe" (
    set "OBSIDIAN_EXE=%LOCALAPPDATA%\Programs\Obsidian\Obsidian.exe"
  ) else if exist "%LOCALAPPDATA%\Obsidian\Obsidian.exe" (
    set "OBSIDIAN_EXE=%LOCALAPPDATA%\Obsidian\Obsidian.exe"
  ) else if exist "%ProgramFiles%\Obsidian\Obsidian.exe" (
    set "OBSIDIAN_EXE=%ProgramFiles%\Obsidian\Obsidian.exe"
  ) else if exist "D:\Install\Obsidian\Obsidian.exe" (
    set "OBSIDIAN_EXE=D:\Install\Obsidian\Obsidian.exe"
  )
)

if not defined OBSIDIAN_EXE (
  echo [错误] 未自动找到 Obsidian 可执行文件，请先设置环境变量 OBSIDIAN_EXE。
  exit /b 1
)
if not exist "%OBSIDIAN_EXE%" (
  echo [错误] 未找到 Obsidian 可执行文件: %OBSIDIAN_EXE%（可通过环境变量 OBSIDIAN_EXE 指定）
  exit /b 1
)

echo [启动] 正在以本地调试模式启动 Obsidian (127.0.0.1:%OBS_DEBUG_PORT%) ...
start "" "%OBSIDIAN_EXE%" --remote-debugging-port=%OBS_DEBUG_PORT% --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion
exit /b 0
