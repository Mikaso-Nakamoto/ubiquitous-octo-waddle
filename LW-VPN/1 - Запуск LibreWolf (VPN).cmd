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
start "" "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0vpn\scripts\Launcher.ps1"
exit /b 0
