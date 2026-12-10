@echo off
chcp 65001 >nul
title 3C 成品仓 WMS - 云端共享服务
cd /d "%~dp0"

echo ============================================
echo   3C 成品仓 WMS · 云端共享模式
echo ============================================
echo  这是带后端的版本：数据存在服务器上，
echo  同一地址打开的每个人看到的是同一份数据。
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有找到 Node.js，无法启动后端服务。
  echo.
  echo 请先安装 Node.js（建议 18 以上）：https://nodejs.org/zh-cn
  echo 安装后重新双击本文件即可。
  echo.
  pause
  exit /b 1
)

set PORT=8080
netstat -ano | findstr ":%PORT% " >nul 2>nul
if %errorlevel%==0 (
  echo [提示] 端口 %PORT% 已被占用，尝试 8081 ...
  set PORT=8081
)

echo 本机访问：http://localhost:%PORT%/
echo 局域网访问：http://本机IP:%PORT%/  （同一 WiFi 下的其他人可直接打开）
echo 停止服务：关闭本窗口，或按 Ctrl + C（数据已保存，重启不丢）
echo ============================================
start "" http://localhost:%PORT%/
node server.js

pause
