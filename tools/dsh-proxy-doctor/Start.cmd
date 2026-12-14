@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "NODE_OPTIONS="
set "NODE_PATH="
set "APP_ROOT=%~dp0"
set "ENGINE=%APP_ROOT%runtime\node.exe"
if exist "%ENGINE%" goto ready
set "ENGINE=%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if exist "%ENGINE%" goto ready
set "ENGINE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if exist "%ENGINE%" goto ready
set "ENGINE=%ProgramFiles%\nodejs\node.exe"
if exist "%ENGINE%" goto ready
echo Cannot find Node.js 24. Use the portable Windows package with runtime\node.exe.
pause
exit /b 1
:ready
if /i "%~1"=="--check" goto check
if /i "%~1"=="--live-check" goto live
"%ENGINE%" "%APP_ROOT%scripts\menu.mjs"
if errorlevel 1 pause
exit /b %errorlevel%
:check
"%ENGINE%" "%APP_ROOT%scripts\menu.mjs" --check
exit /b %errorlevel%
:live
if not "%~2"=="--allow-direct" exit /b 1
"%ENGINE%" "%APP_ROOT%tests\live.mjs" --allow-direct
exit /b %errorlevel%
