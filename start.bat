@echo off
chcp 65001 >nul
title 3C 成品仓 WMS - 本地服务
cd /d "%~dp0"

echo ============================================
echo   3C 成品仓仓储管理系统 (WMS) 本地启动器
echo ============================================
echo.
echo  不想起服务？直接用在线版：
echo  https://wms-3c-warehouse.app.workbuddy.host/?sharecode=BRDR2D3ZEU
echo.

set PORT=5173

:check_port
netstat -ano | findstr ":%PORT% " >nul 2>nul
if %errorlevel%==0 (
  echo [提示] 端口 %PORT% 已被占用，尝试 %PORT%+1 ...
  set /a PORT=%PORT%+1
  goto check_port
)

echo [1/3] 使用端口 %PORT%
echo [2/3] 启动本地服务器...

where node >nul 2>nul
if %errorlevel%==0 (
  echo [3/3] 检测到 Node.js，启动「云端共享模式」（数据存服务器，多人同一份）
  start "" http://localhost:%PORT%/
  echo.
  echo 关闭此窗口即停止服务。
  echo ============================================
  node server.js
  goto end
)

where py >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:%PORT%/
  echo [3/3] 浏览器正在打开 http://localhost:%PORT%/
  echo.
  echo 关闭此窗口即停止服务。
  echo ============================================
  py -m http.server %PORT%
  goto end
)

where node >nul 2>nul
if %errorlevel%==0 (
  echo [提示] 未找到 Python，改用 Node 启动（首次会下载 serve 包，需要联网）
  start "" http://localhost:%PORT%/
  echo.
  echo 关闭此窗口即停止服务。
  echo ============================================
  call npx --yes serve -l %PORT% .
  goto end
)

echo.
echo [错误] 没有找到 Python 或 Node.js。
echo.
echo 最省事的办法：直接用在线版，什么都不用装
echo   https://wms-3c-warehouse.app.workbuddy.host/?sharecode=BRDR2D3ZEU
echo.
echo 或者在本地安装运行环境：
echo   1. 安装 Python 3 后重新双击本文件
echo   2. 安装 Node.js 后重新双击本文件
echo   3. 用 VS Code 的 Live Server 插件打开本项目
echo.
pause
goto end

:end
pause
