@echo off
setlocal
title Mkvplex Dolby Vision
rem Opens Mkvplex Web in its own Microsoft Edge window with Dolby Vision allowed, and puts a shortcut on the desktop.
rem It uses its own Edge profile, so your normal Edge windows and settings stay as they are. No admin rights needed.

set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" (
  echo Microsoft Edge was not found on this PC.
  pause
  exit /b 1
)

set "MKV_EDGE=%EDGE%"
set "MKV_ARGS=--user-data-dir="%LOCALAPPDATA%\MkvplexWebDolby" --no-first-run --disable-background-mode --autoplay-policy=no-user-gesture-required --enable-features=MediaFoundationClearPlayback --app=https://mkvplex.bridgex.dpdns.org/"

powershell -NoProfile -Command "$l=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Mkvplex Dolby Vision.lnk')); $l.TargetPath=$env:MKV_EDGE; $l.Arguments=$env:MKV_ARGS; $l.Save(); $r=(New-Object -ComObject WScript.Shell).CreateShortcut($l.FullName); if ($r.Arguments -notlike '*MediaFoundationClearPlayback*mkvplex.bridgex.dpdns.org/') { 'WARNING: Windows cut the shortcut. Start Mkvplex with this file, not with the shortcut.' }; if (-not (Get-AppxPackage *HEVCVideoExtension*)) { 'HEVC Video Extensions was not found. Get it from the Microsoft Store.' }; if (-not (Get-AppxPackage *DolbyVision*)) { 'Dolby Vision Extensions was not found. Get it from the Microsoft Store.' }"

echo.
echo The shortcut "Mkvplex Dolby Vision" is on your desktop.
echo Before you play: switch HDR on (Win + Alt + B).
echo.
start "" "%EDGE%" %MKV_ARGS%
timeout /t 8
