@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist "vpn\scripts\Launcher.ps1" (
  echo [LW-VPN] Folder structure is broken: vpn\scripts\Launcher.ps1 not found.
  echo Copy the whole LW-VPN folder to the SSD, keeping subfolders intact.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0vpn\scripts\UpdateSubscription.ps1"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [exit code: %RC%]
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0vpn\scripts\Pause.ps1"
exit /b %RC%
