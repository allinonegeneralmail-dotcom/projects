@echo off
rem ====================================================================
rem  Remove phone access.bat
rem  Undoes "Allow phones and tablets.bat": deletes the Windows Firewall
rem  rule it added. Needs administrator rights: Windows will ask for
rem  permission. It does not touch the app or its data.
rem ====================================================================
setlocal EnableExtensions DisableDelayedExpansion
title Pharma ERP - Remove phone access

rem Must be the same rule name as in "Allow phones and tablets.bat".
set "RULE_NAME=Pharma ERP - phones and tablets"

rem After Windows has given permission, this file is started a second
rem time with the word "elevated". The explanation was already shown.
if /i "%~1"=="elevated" goto elevated

echo.
echo  ============================================================
echo    Pharma ERP - remove phone access
echo  ============================================================
echo.
echo    This deletes the Windows Firewall rule named
echo      "%RULE_NAME%"
echo    that "Allow phones and tablets" added.
echo.
echo    After this, phones and tablets can no longer open Pharma ERP
echo    on this PC. The app still works on this PC itself.
echo    Nothing else is changed. Your data is not touched.
echo.

echo    Next, Windows will ask:
echo      "Do you want to allow this app to make changes to your
echo       device?"
echo    Choose Yes. The app it names is Windows PowerShell or
echo    Windows Command Processor. That is normal.
echo.
echo    Press any key to continue, or close this window to cancel.
pause >nul
echo.

rem Already running as administrator? Then no need to ask Windows.
rem S-1-16-12288 = high integrity (administrator), S-1-16-16384 = system.
whoami /groups 2>nul | findstr /C:"S-1-16-12288" /C:"S-1-16-16384" >nul
if not errorlevel 1 goto delete_rule

rem Start this same file again with administrator rights.
set "PE_SELF=%~f0"
powershell -NoProfile -Command "try { Start-Process -FilePath $env:PE_SELF -ArgumentList 'elevated' -Verb RunAs -ErrorAction Stop; exit 0 } catch { exit 1 }"
if errorlevel 1 goto not_allowed
rem The work continues in the new window. This one can close.
exit /b 0

rem ====================================================================
:elevated
echo.
whoami /groups 2>nul | findstr /C:"S-1-16-12288" /C:"S-1-16-16384" >nul
if errorlevel 1 goto not_allowed

:delete_rule
rem Is the rule there at all?
netsh advfirewall firewall show rule name="%RULE_NAME%" >nul 2>nul
if errorlevel 1 goto no_rule

netsh advfirewall firewall delete rule name="%RULE_NAME%"
rem Check by looking again: the rule must be gone now.
netsh advfirewall firewall show rule name="%RULE_NAME%" >nul 2>nul
if not errorlevel 1 goto failed

echo.
echo    Done. The firewall rule was removed.
echo    Phones and tablets can no longer open Pharma ERP on this PC.
echo.
echo    To allow them again, run "Allow phones and tablets".
goto end_pause

:no_rule
echo.
echo    There is no such rule on this PC, so there was nothing to
echo    remove. Nothing was changed.
goto end_pause

:failed
echo.
echo    Sorry, the firewall rule could not be removed. It is still
echo    there. Take a photo of this window and send it to the person
echo    who set up the app.
goto end_pause

:not_allowed
echo.
echo    Nothing was changed.
echo.
echo    Windows did not give permission. To try again, double-click
echo    "Remove phone access" and choose Yes when Windows asks.
echo    If Windows asks for a password, it needs the password of an
echo    administrator of this PC.
echo.
echo    Another way: right-click "Remove phone access" and choose
echo    "Run as administrator".
goto end_pause

:end_pause
echo.
echo    Press any key to close this window.
pause >nul
exit /b 0
