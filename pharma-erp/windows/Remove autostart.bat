@echo off
rem ====================================================================
rem  Remove autostart.bat
rem  Undoes "Install autostart.bat": removes the "Pharma ERP" shortcut
rem  from your Windows Startup folder. No administrator rights needed.
rem  It does not touch the app or its data.
rem ====================================================================
setlocal EnableExtensions DisableDelayedExpansion
title Pharma ERP - Remove autostart

set "PE_LINK_NAME=Pharma ERP.lnk"

echo.
echo  ============================================================
echo    Pharma ERP - stop starting automatically
echo  ============================================================
echo.
echo    This removes the "Pharma ERP" shortcut from your Windows
echo    Startup folder, so the app no longer starts by itself when
echo    you sign in.
echo.
echo    The app and your data are not touched.
echo.
echo    Press any key to continue, or close this window to cancel.
pause >nul
echo.

rem Ends with 0 = removed, 3 = there was no shortcut, anything else = failed.
powershell -NoProfile -Command "try { $link = Join-Path ([Environment]::GetFolderPath('Startup')) $env:PE_LINK_NAME; if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force -ErrorAction Stop; exit 0 } else { exit 3 } } catch { Write-Host $_.Exception.Message; exit 1 }"
set "RESULT=%ERRORLEVEL%"
if "%RESULT%"=="0" goto removed
if "%RESULT%"=="3" goto not_installed
goto failed

:removed
echo    Done. Pharma ERP will no longer start by itself.
echo.
echo    If the app is running right now, it keeps running until you
echo    close its window. To start it another day, double-click
echo    "Start Pharma ERP".
goto end_pause

:not_installed
echo    Autostart was not switched on, so there was nothing to
echo    remove. Nothing was changed.
goto end_pause

:failed
echo.
echo    Sorry, the shortcut could not be removed.
echo.
echo    You can do it by hand:
echo      1. Hold the Windows key and press R.
echo      2. Type   shell:startup   and press Enter. A folder opens.
echo      3. Delete the shortcut named "Pharma ERP" in that folder.
goto end_pause

:end_pause
echo.
echo    Press any key to close this window.
pause >nul
exit /b 0
