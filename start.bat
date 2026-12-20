@echo off
rem ===========================================================================
rem  start.bat -- run VisualFlow Studio and open it in Chrome
rem ---------------------------------------------------------------------------
rem  Serves the folder over http://localhost so the browser gives us a proper
rem  origin (real clipboard API, no file:// quirks). If no Python is installed
rem  it falls back to opening index.html directly -- the app is plain classic
rem  scripts with no fetch() and no ES modules, so it works either way.
rem
rem  Re-invokes itself with --open to launch the browser after a short delay;
rem  that keeps the server in the foreground of THIS window, so closing the
rem  window (or Ctrl+C) shuts everything down cleanly.
rem ===========================================================================

setlocal EnableExtensions EnableDelayedExpansion

if /i "%~1"=="--open" goto :open_browser

cd /d "%~dp0"
title VisualFlow Studio

if not exist "index.html" (
  echo [x] index.html not found next to start.bat -- is the folder complete?
  pause
  exit /b 1
)

rem ---------------------------------------------------------------- Chrome ---
set "CHROME="
for %%P in (
  "%ProgramFiles%\Google\Chrome\Application\chrome.exe"
  "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
  "%LocalAppData%\Google\Chrome\Application\chrome.exe"
) do if not defined CHROME if exist "%%~P" set "CHROME=%%~P"

if not defined CHROME (
  for /f "tokens=2,*" %%A in (
    'reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" /ve 2^>nul ^| find "REG_"'
  ) do set "CHROME=%%B"
)

rem --------------------------------------------------------------- runtime ---
rem serve.py is http.server plus a no-store Cache-Control, which is the
rem difference between seeing an edit after a reload and not seeing it. Same
rem argument shape either way, so only the module name changes here.
set "PY="
where python >nul 2>&1 && set "PY=python"
if not defined PY where py >nul 2>&1 && set "PY=py -3"

set "SERVE="
if defined PY (
  if exist "serve.py" (set "SERVE=!PY! serve.py") else (set "SERVE=!PY! -m http.server")
)

if not defined SERVE (
  echo [!] No Python found -- opening index.html directly instead.
  echo     ^(Everything works; only the one-click Copy button falls back to
  echo      the older clipboard API.^)
  echo.
  call :launch "%~dp0index.html"
  exit /b 0
)

rem ------------------------------------------------------------------ port ---
set "PORT="
for %%P in (8765 8766 8767 8768 8769 8770) do (
  if not defined PORT (
    netstat -an | findstr /c:":%%P " | findstr /i "LISTENING" >nul 2>&1
    if errorlevel 1 set "PORT=%%P"
  )
)
if not defined PORT (
  echo [x] Ports 8765-8770 are all busy. Close something and try again.
  pause
  exit /b 1
)

set "URL=http://localhost:!PORT!/index.html"

echo.
echo   VisualFlow Studio   Code ^<-^> Flowchart ^<-^> Algorithm
echo   ------------------------------------------------------
echo   serving  %CD%
echo   at       !URL!
if defined CHROME (echo   browser  Google Chrome) else (echo   browser  system default ^(Chrome not found^))
echo.
echo   Press Ctrl+C or close this window to stop.
echo.

start "" /min "%~f0" --open "!URL!" "!CHROME!"

rem Foreground the server so its lifetime is tied to this window.
%SERVE% !PORT! --bind 127.0.0.1
exit /b 0


rem ===========================================================================
rem  --open <url> <chrome-path>   : wait for the server, then open a browser
rem ===========================================================================
:open_browser
set "TARGET=%~2"
set "BROWSER=%~3"

rem Give http.server a moment to bind before Chrome asks for the page.
timeout /t 2 /nobreak >nul 2>&1 || ping -n 3 127.0.0.1 >nul 2>&1

if not "%BROWSER%"=="" (
  start "" "%BROWSER%" --new-window "%TARGET%"
) else (
  start "" "%TARGET%"
)
exit /b 0


rem ===========================================================================
rem  :launch <target>   : no-server fallback
rem ===========================================================================
:launch
if defined CHROME (
  start "" "%CHROME%" --new-window --allow-file-access-from-files "%~1"
) else (
  start "" "%~1"
)
exit /b 0
