@echo off
chcp 65001 >nul
setlocal

rem ============================================================
rem Start an isolated Obsidian debug instance (local-only CDP)
rem Default port: 9222 (override with OBS_DEBUG_PORT env var)
rem Safe to run alongside your normal Obsidian without conflicts.
rem ============================================================

echo [启动] 正在启动独立隔离调试版 Obsidian (不干扰当前正在使用的 Obsidian)...
node "%~dp0cli.mjs" launch %*
exit /b %errorlevel%
