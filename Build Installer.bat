@echo off
setlocal EnableExtensions
title Moon Reader - Build Installer
cd /d "%~dp0"

echo ============================================
echo   Moon Reader - building the installer
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 goto :nonode

for /f "tokens=1 delims=." %%v in ('node -v') do set NODEMAJOR=%%v
set NODEMAJOR=%NODEMAJOR:v=%
if %NODEMAJOR% LSS 24 goto :oldnode

for /f "delims=" %%v in ('node -p "require(\"./package.json\").version"') do set PKGVERSION=%%v

echo [1/3] Installing dependencies (first run takes a few minutes)...
call npm ci
if errorlevel 1 goto :fail

echo.
echo [2/3] Building the installer...
call npm run dist
if errorlevel 1 goto :fail

echo.
echo [3/3] Done.
echo.
echo Installer: %~dp0dist\Moon-Reader-Setup-%PKGVERSION%.exe
echo (Windows SmartScreen may warn because it is unsigned: More info ^> Run anyway)
echo.
if exist "%~dp0dist" start "" explorer "%~dp0dist"
pause
exit /b 0

:nonode
echo Node.js is not installed. Moon Reader needs Node.js 24 or newer to build.
echo.
where winget >nul 2>nul
if errorlevel 1 goto :getnode
choice /c YN /m "Install Node.js LTS now with winget"
if errorlevel 2 goto :getnode
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
echo.
echo Node.js installed. Close this window and double-click this file again.
pause
exit /b 0

:getnode
echo Download it from https://nodejs.org, install it, then double-click this file again.
start "" https://nodejs.org/en/download
pause
exit /b 1

:oldnode
echo Your Node.js is too old (found v%NODEMAJOR%, need 24 or newer).
echo Download the current LTS from https://nodejs.org, install it, then run this file again.
start "" https://nodejs.org/en/download
pause
exit /b 1

:fail
echo.
echo Build failed. Scroll up to see the error message.
pause
exit /b 1
