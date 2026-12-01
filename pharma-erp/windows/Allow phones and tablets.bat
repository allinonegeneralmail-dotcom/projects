@echo off
rem ====================================================================
rem  Allow phones and tablets.bat
rem  Adds one Windows Firewall rule so that phones and tablets on your
rem  own Wi-Fi can open Pharma ERP on this PC.
rem  Needs administrator rights: Windows will ask for permission.
rem  Undo it with "Remove phone access.bat".
rem ====================================================================
setlocal EnableExtensions DisableDelayedExpansion
title Pharma ERP - Allow phones and tablets

rem Must be the same port as in "Start Pharma ERP.bat", and the same
rem rule name as in "Remove phone access.bat".
set "PORT=3000"
set "RULE_NAME=Pharma ERP - phones and tablets"

rem After Windows has given permission, this file is started a second
rem time with the word "elevated". The explanation was already shown.
if /i "%~1"=="elevated" goto elevated

echo.
echo  ============================================================
echo    Pharma ERP - allow phones and tablets
echo  ============================================================
echo.
echo    Windows normally blocks other devices from reaching this PC.
echo    This lets phones and tablets on YOUR OWN Wi-Fi open
echo    Pharma ERP.
echo.
echo    What it is about to do:
echo      - Add ONE rule to Windows Firewall, named
echo        "%RULE_NAME%".
echo      - The rule allows incoming connections to port %PORT% only.
echo        That is the port Pharma ERP uses.
echo      - The rule works only on networks that Windows has marked
echo        as "Private", such as your shop or home Wi-Fi. It does
echo        not work on "Public" networks such as a cafe or hotel.
echo.
echo    What it does NOT do:
echo      - It does not switch the firewall off.
echo      - It does not open this PC to the internet.
echo      - It does not change anything else.
echo.
echo    You can undo it at any time with "Remove phone access".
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
if not errorlevel 1 goto add_rule

rem Start this same file again with administrator rights. Windows shows
rem its permission prompt. The path goes through an environment
rem variable so that spaces or apostrophes in it cannot break anything.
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

:add_rule
rem Remove an older copy of the rule first, so there is never more
rem than one. Then add it.
netsh advfirewall firewall delete rule name="%RULE_NAME%" >nul 2>nul
netsh advfirewall firewall add rule name="%RULE_NAME%" dir=in action=allow protocol=TCP localport=%PORT% profile=private description="Lets phones and tablets on a private network open Pharma ERP on this PC."
if errorlevel 1 goto failed

echo.
echo    Done. The firewall rule was added:
echo      name     : %RULE_NAME%
echo      allows   : incoming connections to port %PORT%
echo      networks : Private only
echo.
echo    Phones and tablets on the same Wi-Fi can now open the address
echo    shown in the "Start Pharma ERP" window.

rem Tell the user if Windows treats the current network as Public,
rem because the rule does not apply there. Ends with 3 in that case.
powershell -NoProfile -Command "try { if (Get-NetConnectionProfile -ErrorAction Stop | Where-Object { $_.NetworkCategory -eq 'Public' }) { exit 3 } else { exit 0 } } catch { exit 0 }"
if "%ERRORLEVEL%"=="3" goto public_note
goto end_pause

:public_note
echo.
echo  ------------------------------------------------------------
echo    ONE MORE STEP IS NEEDED
echo.
echo    Windows has marked the network this PC is on as "Public".
echo    The rule only works on "Private" networks, so phones will
echo    not connect yet.
echo.
echo    If this is your own shop or home Wi-Fi, change it to Private:
echo      Windows 11: Settings, Network and internet, Wi-Fi, then the
echo                  name of your Wi-Fi. Under "Network profile
echo                  type" choose "Private network".
echo      Windows 10: Settings, Network and Internet, Wi-Fi, then
echo                  click the name of your Wi-Fi. Under "Network
echo                  profile" choose "Private".
echo    If the PC uses a cable, choose Ethernet instead of Wi-Fi.
echo.
echo    Do NOT do this on a Wi-Fi you do not own.
goto end_pause

:failed
echo.
echo    Sorry, the firewall rule could not be added.
echo    The lines above are what Windows reported. Nothing else was
echo    changed. Take a photo of this window and send it to the
echo    person who set up the app.
goto end_pause

:not_allowed
echo.
echo    Nothing was changed.
echo.
echo    Windows did not give permission. To try again, double-click
echo    "Allow phones and tablets" and choose Yes when Windows asks.
echo    If Windows asks for a password, it needs the password of an
echo    administrator of this PC.
echo.
echo    Another way: right-click "Allow phones and tablets" and choose
echo    "Run as administrator".
goto end_pause

:end_pause
echo.
echo    Press any key to close this window.
pause >nul
exit /b 0
