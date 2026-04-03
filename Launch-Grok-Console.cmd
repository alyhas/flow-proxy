@echo off
setlocal
cd /d "%~dp0"
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "& { Set-Location -LiteralPath '%~dp0'; $env:GROK_DESKTOP_AUTO_START='proxy,tunnel'; & node .\frontend\desktop\scripts\desktop-start-auto.js }"
endlocal
