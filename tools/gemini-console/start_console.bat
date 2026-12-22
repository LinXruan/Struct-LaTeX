@echo off
title Gemini Indirect Console - Struct-LaTeX
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [Error] Node.js was not found in PATH.
  pause
  exit /b 1
)

:loop
echo [Launcher] Starting Gemini Indirect Console...
node "%~dp0bridge.mjs"
set "EXIT_CODE=%errorlevel%"
if "%EXIT_CODE%"=="75" (
  echo.
  echo [Launcher] Restart requested ^(code 75^), reloading bridge...
  echo.
  goto :loop
)
echo.
echo [Launcher] Console exited with code %EXIT_CODE%.
pause
