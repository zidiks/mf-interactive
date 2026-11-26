@echo off
setlocal
cd /d "%~dp0"
if exist "%~dp0node.exe" (
  "%~dp0node.exe" "%~dp0serve.mjs" --open
) else (
  node "%~dp0serve.mjs" --open
)
if errorlevel 1 pause
