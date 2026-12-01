@echo off
rem ====================================================================
rem  Install autostart.bat
rem  Makes Pharma ERP start by itself when you sign in to Windows.
rem  It puts one shortcut in your own Startup folder. No administrator
rem  rights are needed. Undo it with "Remove autostart.bat".
rem ====================================================================
setlocal EnableExtensions DisableDelayedExpansion
title Pharma ERP - Install autostart

rem These are handed to PowerShell as environment variables, so that
rem spaces, brackets or apostrophes in the folder name cannot break it.
set "PE_TARGET=%~dp0Start Pharma ERP.bat"
for %%I in ("%~dp0..") do set "PE_WORKDIR=%%~fI"
set "PE_LINK_NAME=Pharma ERP.lnk"

echo.
echo  ============================================================
echo    Pharma ERP - start automatically
echo  ============================================================
echo.
echo    This makes Pharma ERP start by itself every time you sign
echo    in to Windows on this PC.
echo.
echo    What it does:
echo      - It puts one shortcut named "Pharma ERP" in your Windows
echo        Startup folder. Nothing else on the PC is changed.
echo      - After you sign in, the app starts in a minimised window.
echo        Look for "Pharma ERP" on the taskbar.
echo.
echo    You can undo this at any time with "Remove autostart".
echo.

if not exist "%PE_TARGET%" goto missing_start

echo    Press any key to continue, or close this window to cancel.
pause >nul
echo.

rem WindowStyle 7 = start minimised. The word "autostart" tells the
rem start file not to open the browser at sign-in.
powershell -NoProfile -Command "try { $link = Join-Path ([Environment]::GetFolderPath('Startup')) $env:PE_LINK_NAME; $s = (New-Object -ComObject WScript.Shell).CreateShortcut($link); $s.TargetPath = $env:PE_TARGET; $s.Arguments = 'autostart'; $s.WorkingDirectory = $env:PE_WORKDIR; $s.WindowStyle = 7; $s.Description = 'Starts Pharma ERP when you sign in to Windows'; $s.Save(); if (Test-Path -LiteralPath $link) { exit 0 } else { exit 1 } } catch { Write-Host $_.Exception.Message; exit 1 }"
if errorlevel 1 goto failed

echo    Done.
echo.
echo    Pharma ERP will now start by itself each time you sign in
echo    to Windows.
echo.
echo    It has NOT been started right now. To use it today,
echo    double-click "Start Pharma ERP".
echo.
echo    If you ever move the Pharma ERP folder to another place,
echo    run "Install autostart" again from the new place.
goto end_pause

:missing_start
echo    The file "Start Pharma ERP.bat" is missing from this folder:
echo       "%~dp0"
echo.
echo    Nothing was changed. Keep all the files of the "windows"
echo    folder together, then try again.
goto end_pause

:failed
echo.
echo    Sorry, the shortcut could not be made. Nothing was changed.
echo.
echo    You can do it by hand:
echo      1. Hold the Windows key and press R.
echo      2. Type   shell:startup   and press Enter. A folder opens.
echo      3. Right-click "Start Pharma ERP" in this "windows" folder,
echo         choose Copy.
echo      4. Right-click inside the folder that opened and choose
echo         "Paste shortcut".
goto end_pause

:end_pause
echo.
echo    Press any key to close this window.
pause >nul
exit /b 0
