@echo off
rem ====================================================================
rem  Start Pharma ERP.bat
rem  Double-click to start the app on this PC. Keep the window open:
rem  closing it stops the app.
rem
rem  All paths are worked out from the folder this file is in, so it
rem  does not matter which folder it is started from.
rem ====================================================================
setlocal EnableExtensions DisableDelayedExpansion

rem Port the app listens on. The other .bat files in this folder use the
rem same number. If you change it, change it in all of them.
set "PORT=3000"
rem 0.0.0.0 lets phones and tablets on the same network reach the app.
set "HOST=0.0.0.0"

rem This file is in the "windows" folder inside the app folder. The data
rem file always stays in the app folder, wherever this is started from.
set "SELF=%~f0"
for %%I in ("%~dp0..") do set "APP_DIR=%%~fI"
set "DB_FILE=%APP_DIR%\data.db"
set "BACKUP_DIR=%APP_DIR%\backups"
set "LOG_FILE=%APP_DIR%\pharma-erp.log"
set "OLD_LOG_FILE=%APP_DIR%\pharma-erp.previous.log"

rem Internal use: a second copy of this file runs in the background to
rem open the browser once the app answers (see the end of this file).
if "%~1"=="__open_browser__" goto open_browser

rem "autostart" is passed by the shortcut that "Install autostart.bat"
rem makes. In that case the browser is not opened.
set "AUTOSTART="
if /i "%~1"=="autostart" set "AUTOSTART=1"

title Pharma ERP - keep this window open

if not exist "%APP_DIR%\server.js" goto no_app_files
cd /d "%APP_DIR%" 2>nul || goto bad_folder

rem ---- Is Node.js installed? ----------------------------------------
where node >nul 2>nul
if not errorlevel 1 goto have_node
rem Not on the PATH. Try the standard install folder, in case Node.js
rem was installed a moment ago and Windows has not refreshed yet.
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>nul
if errorlevel 1 goto no_node

:have_node
rem ---- Is it new enough? Needs 22.13 or newer. -----------------------
node -e "var v=process.versions.node.split('.');process.exit(v[0]>22||(v[0]==22&&v[1]>=13)?0:1)"
if errorlevel 1 goto old_node

rem ---- Is the app already running? -----------------------------------
rem The check ends with 0 = Pharma ERP answers on the port,
rem 1 = some other program answers on the port, 2 = the port is free.
node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/',{signal:AbortSignal.timeout(5000)}).then(function(r){return r.text()}).then(function(t){process.exit(/pharma/i.test(t)?0:1)}).catch(function(e){process.exit(e.name=='TimeoutError'?1:2)})"
if errorlevel 2 goto start_app
if errorlevel 1 goto port_taken
goto already_running

rem ====================================================================
:start_app
echo.
echo  ============================================================
echo    Pharma ERP is starting
echo  ============================================================
call :show_addresses
if not defined AUTOSTART echo    Your browser will open by itself in a few seconds.
if not defined AUTOSTART echo.
echo    Your data is kept in this file:
echo       "%DB_FILE%"
echo    A backup copy is made every day in this folder:
echo       "%BACKUP_DIR%"
echo.
echo    KEEP THIS WINDOW OPEN while you use the app.
echo    You can minimise it. Closing it stops the app.
echo  ------------------------------------------------------------
echo.

rem Open the browser when the app is ready (not when started by Windows
rem at sign-in). The helper shares this window and ends by itself.
if not defined AUTOSTART start "" /b cmd /d /c call "%SELF%" __open_browser__

rem The app's own messages go to a log file, not to this window.
rem Reason: Windows pauses a program that writes to a window while
rem someone is selecting text in that window with the mouse. One stray
rem click here could then freeze the app for everybody.
rem The log of the run before this one is kept as well.
if exist "%LOG_FILE%" move /y "%LOG_FILE%" "%OLD_LOG_FILE%" >nul 2>nul
node --disable-warning=ExperimentalWarning "%APP_DIR%\server.js" >"%LOG_FILE%" 2>&1
set "EXITCODE=%ERRORLEVEL%"

echo.
echo  ------------------------------------------------------------
echo    Pharma ERP has stopped.  (code %EXITCODE%)
echo.
rem -1073741510 is what Windows reports after Ctrl+C.
if "%EXITCODE%"=="-1073741510" goto stopped_by_user
if "%EXITCODE%"=="0" goto stopped_quietly
echo    This is what the app reported:
echo.
if exist "%LOG_FILE%" type "%LOG_FILE%"
echo.
echo    If the lines above mention EADDRINUSE, another program is
echo    using port %PORT%. Restart the PC and start Pharma ERP again.
echo.
echo    For anything else, take a photo of this window and send it
echo    to the person who set up the app. The same lines are saved in:
echo       "%LOG_FILE%"
echo.
echo    Your data has not been deleted. It is still in:
echo       "%DB_FILE%"
goto end_pause

:stopped_by_user
echo    You stopped it from the keyboard. Your data is saved.
echo    To use the app again, double-click "Start Pharma ERP".
goto end_pause

:stopped_quietly
echo    It closed without reporting a problem.
echo    If this happens every time you start it, move the whole
echo    Pharma ERP folder to a simple place such as C:\PharmaERP
echo    and start it from there.
goto end_pause

rem ====================================================================
:already_running
if defined AUTOSTART exit /b 0
echo.
echo    Pharma ERP is already running on this PC.
call :show_addresses
echo    Opening it in your browser now.
echo.
echo    You can close THIS window. The app keeps running in its own
echo    window: look for "Pharma ERP" on the taskbar.
start "" "http://localhost:%PORT%/"
goto end_pause

rem ====================================================================
:port_taken
echo.
echo    Pharma ERP cannot start.
echo.
echo    Another program on this PC is already using port %PORT%,
echo    and it is not Pharma ERP.
echo.
echo    What to do:
echo      1. Restart the PC.
echo      2. Double-click "Start Pharma ERP" again.
echo      3. If you see this message again, ask the person who set up
echo         the app to change the port number.
goto end_pause

rem ====================================================================
:no_node
echo.
echo    Pharma ERP needs a free program called Node.js.
echo    It is not installed on this PC yet.
goto node_help

:old_node
set "NODE_VER=unknown"
for /f "delims=" %%V in ('node -v 2^>nul') do set "NODE_VER=%%V"
echo.
echo    The Node.js on this PC is too old. It is version %NODE_VER%.
echo    Pharma ERP needs version 22.13 or newer.

:node_help
echo.
echo    What to do:
echo.
echo      1. Open this page in your browser:
echo.
echo             https://nodejs.org/en/download
echo.
echo      2. Download the Windows Installer (the file ending in .msi)
echo         and run it. Keep clicking Next until it finishes.
echo.
echo      3. Double-click "Start Pharma ERP" again.
goto end_pause

rem ====================================================================
:no_app_files
echo.
echo    This file cannot find the rest of the app.
echo.
echo    It must stay inside the "windows" folder of the Pharma ERP
echo    folder. Do not move it out on its own.
echo.
echo    If you opened it from inside a ZIP file: close this window,
echo    right-click the ZIP file, choose "Extract All", then open the
echo    new folder and start it from there.
goto end_pause

:bad_folder
echo.
echo    Pharma ERP cannot run from this place:
echo       "%APP_DIR%"
echo.
echo    Copy the whole Pharma ERP folder onto this PC's own disk,
echo    for example to C:\PharmaERP, and start it from there.
echo    Do not run it from a network drive.
goto end_pause

rem ====================================================================
:end_pause
echo.
echo    Press any key to close this window.
pause >nul
exit /b 1

rem ====================================================================
rem  Prints the addresses to open. Node lists this PC's IPv4 addresses,
rem  one per line: the address, a bar character, the adapter name.
:show_addresses
echo.
echo    On this PC, open:
echo.
echo        http://localhost:%PORT%
echo.
echo    On a phone or tablet on the same Wi-Fi, open:
echo.
set "FOUND_IP="
for /f "tokens=1,* delims=|" %%A in ('node -e "var n=require('os').networkInterfaces();for(var k in n)for(var a of n[k])if(a.family=='IPv4'&&a.internal==false&&a.address.startsWith('169.254.')==false)console.log(a.address+'|'+(k.match(/[A-Za-z0-9 ._-]/g)||[]).join(''))"') do set "FOUND_IP=1" & echo        http://%%A:%PORT%     [%%B]
if not defined FOUND_IP echo        This PC is not connected to a network right now.
echo.
echo    If a phone cannot connect, run "Allow phones and tablets"
echo    in this folder once.
echo.
exit /b 0

rem ====================================================================
rem  Background helper. Waits until the app accepts connections (up to
rem  about a minute), then opens the default browser.
:open_browser
node -e "var n=0;(function t(){var s=require('net').connect(+process.env.PORT,'127.0.0.1');s.on('connect',function(){process.exit(0)});s.on('error',function(){if(++n>=20)process.exit(1);setTimeout(t,500)})})()"
if errorlevel 1 exit /b 1
start "" "http://localhost:%PORT%/"
exit /b 0
