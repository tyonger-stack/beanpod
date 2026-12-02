@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
if not defined BEANPOD_LIBRARY_DIR set "BEANPOD_LIBRARY_DIR=%APPDATA%\beanpod-windows\library"
"%~dp0Beanpod.exe" "%~dp0resources\app.asar\mcp\index.mjs" %*
exit /b %ERRORLEVEL%
