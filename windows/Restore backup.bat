@echo off
rem ====================================================================
rem  Restore backup.bat
rem  Brings back one of the daily backup copies of the data.
rem
rem  Safety rules this file follows:
rem   - It refuses to run while the app is running.
rem   - It never deletes the present data. The present data file and
rem     its two helper files are MOVED into a "before-restore" folder.
rem   - No old helper files are left next to the restored data file.
rem     The app keeps recent work in "data.db-wal" (with an index in
rem     "data.db-shm"). Left beside a restored "data.db" they would be
rem     applied on top of it and spoil the restore.
rem ====================================================================
setlocal EnableExtensions DisableDelayedExpansion
title Pharma ERP - Restore a backup

rem Must be the same port as in "Start Pharma ERP.bat".
set "PORT=3000"

rem This file is in the "windows" folder inside the app folder.
for %%I in ("%~dp0..") do set "APP_DIR=%%~fI"
set "DB_FILE=%APP_DIR%\data.db"
set "BACKUP_DIR=%APP_DIR%\backups"
set "NEW_FILE=%DB_FILE%.restoring"
set "LIST_FILE=%TEMP%\pharma-erp-backups-%RANDOM%%RANDOM%.txt"
set "KEEP_DIR="

echo.
echo  ============================================================
echo    Pharma ERP - bring back a backup
echo  ============================================================
echo.
echo    Use this only when something has gone wrong with your data.
echo.
echo    A backup holds your data as it was when the backup was made.
echo    That is usually when the app was first started on that day.
echo    Bills and entries made after that are not in it.
echo.
echo    Your present data is NOT deleted. It is moved to a safe
echo    folder first, so you can get it back.
echo.

if not exist "%APP_DIR%\server.js" goto no_app_files

rem ---- 1. The app must not be running --------------------------------
rem A program that is listening on the port shows in the netstat list
rem with the far address ending in ":0". This does not depend on the
rem language of Windows.
netstat -ano 2>nul | findstr /R /C:":%PORT% .*:0 " >nul
if not errorlevel 1 goto app_running

rem ---- 2. List the backups, newest first ------------------------------
rem Backup files are named data-YYYY-MM-DD.db. The list is numbered and
rem kept in a temporary file, one line per backup:  number:file name
dir /b /a-d /o-n "%BACKUP_DIR%\data-*.db" 2>nul | findstr /R /X /C:"data-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]\.db" | findstr /N "^" >"%LIST_FILE%"

set "COUNT="
for /f "usebackq tokens=1 delims=:" %%A in ("%LIST_FILE%") do set "COUNT=%%A"
if not defined COUNT goto no_backups

echo    These backups are available, newest first.
echo    The dates are written day/month/year.
echo.
for /f "usebackq tokens=1-5 delims=:-." %%A in ("%LIST_FILE%") do echo        %%A.    %%E/%%D/%%C
echo.

rem ---- 3. Ask which one ----------------------------------------------
:ask
set "PICKNUM="
set /p "PICKNUM=   Type the number of the backup you want and press Enter (or just press Enter to cancel): "
if not defined PICKNUM goto cancelled
rem Accept digits only. The answer is checked without being run.
set PICKNUM 2>nul | findstr /R /X /C:"PICKNUM=[0-9][0-9]*" >nul
if errorlevel 1 goto bad_number
set "PICK="
for /f "usebackq tokens=1,* delims=:" %%A in ("%LIST_FILE%") do if "%%A"=="%PICKNUM%" set "PICK=%%B"
if not defined PICK goto bad_number
if not exist "%BACKUP_DIR%\%PICK%" goto bad_number
goto confirm

:bad_number
echo.
echo    That is not one of the numbers in the list. Please try again.
echo.
goto ask

:confirm
set "PICK_DATE=%PICK%"
for /f "tokens=2-4 delims=-." %%A in ("%PICK%") do set "PICK_DATE=%%C/%%B/%%A"
for %%Z in ("%BACKUP_DIR%\%PICK%") do if "%%~zZ"=="0" goto empty_backup
echo.
echo    You chose the backup of %PICK_DATE%  (file %PICK%).
echo.
echo    The app will show your data as it was in that backup.
echo    Anything entered after it will not be shown any more.
echo    Your present data will be kept in a "before-restore" folder.
echo.
set "ANSWER="
set /p "ANSWER=   To go ahead, type YES and press Enter. Anything else cancels: "
set ANSWER 2>nul | findstr /I /X /C:"ANSWER=YES" >nul
if errorlevel 1 goto cancelled
echo.

rem Check once more that the app was not started in the meantime.
netstat -ano 2>nul | findstr /R /C:":%PORT% .*:0 " >nul
if not errorlevel 1 goto app_running

rem ---- 4. Copy the backup next to the data file and compare it --------
rem The present data is not touched until this copy is known to be good.
copy /b /y "%BACKUP_DIR%\%PICK%" "%NEW_FILE%" >nul || goto copy_failed
fc /b "%BACKUP_DIR%\%PICK%" "%NEW_FILE%" >nul 2>nul
if errorlevel 1 goto copy_failed

rem ---- 5. Move the present data into a "before-restore" folder --------
if exist "%DB_FILE%" goto keep_present
if exist "%DB_FILE%-wal" goto keep_present
if exist "%DB_FILE%-shm" goto keep_present
goto place_new

:keep_present
rem Name the folder with the date and time. If that cannot be read,
rem use a random number instead.
set "STAMP="
for /f "delims=" %%T in ('powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'" 2^>nul') do set "STAMP=%%T"
if not defined STAMP set "STAMP=%RANDOM%%RANDOM%"
set "KEEP_DIR=%BACKUP_DIR%\before-restore_%STAMP%"
if exist "%KEEP_DIR%\" set "KEEP_DIR=%KEEP_DIR%_%RANDOM%"
mkdir "%KEEP_DIR%" 2>nul
if not exist "%KEEP_DIR%\" goto keep_failed

rem The main file goes first. If the app is still running, Windows
rem refuses this move and nothing has been changed yet.
if exist "%DB_FILE%" move /y "%DB_FILE%" "%KEEP_DIR%\data.db" >nul 2>nul
if exist "%DB_FILE%" goto still_in_use
if exist "%DB_FILE%-wal" move /y "%DB_FILE%-wal" "%KEEP_DIR%\data.db-wal" >nul 2>nul
if exist "%DB_FILE%-wal" goto undo
if exist "%DB_FILE%-shm" move /y "%DB_FILE%-shm" "%KEEP_DIR%\data.db-shm" >nul 2>nul
if exist "%DB_FILE%-shm" goto undo

rem ---- 6. Put the copy of the backup in place -------------------------
rem At this point there is no data.db, data.db-wal or data.db-shm left
rem in the app folder: each was checked above after it was moved.
:place_new
move /y "%NEW_FILE%" "%DB_FILE%" >nul 2>nul
if not exist "%DB_FILE%" goto undo

echo.
echo  ------------------------------------------------------------
echo    Done. The backup of %PICK_DATE% is now your data.
echo.
echo    Restored from:
echo       "%BACKUP_DIR%\%PICK%"
echo    It is now here:
echo       "%DB_FILE%"
if defined KEEP_DIR echo    The data you had before was moved, not deleted. It is in:
if defined KEEP_DIR echo       "%KEEP_DIR%"
if not defined KEEP_DIR echo    There was no earlier data file here, so nothing was moved.
echo.
echo    Now double-click "Start Pharma ERP" and check your data.
goto finish

rem ====================================================================
rem  Something failed after the present data was (partly) moved.
rem  Put everything back exactly where it was.
:undo
if defined KEEP_DIR if exist "%KEEP_DIR%\data.db" if not exist "%DB_FILE%" move "%KEEP_DIR%\data.db" "%DB_FILE%" >nul 2>nul
if defined KEEP_DIR if exist "%KEEP_DIR%\data.db-wal" if not exist "%DB_FILE%-wal" move "%KEEP_DIR%\data.db-wal" "%DB_FILE%-wal" >nul 2>nul
if defined KEEP_DIR if exist "%KEEP_DIR%\data.db-shm" if not exist "%DB_FILE%-shm" move "%KEEP_DIR%\data.db-shm" "%DB_FILE%-shm" >nul 2>nul
if defined KEEP_DIR if exist "%KEEP_DIR%\data.db" goto undo_failed
if defined KEEP_DIR if exist "%KEEP_DIR%\data.db-wal" goto undo_failed
if defined KEEP_DIR if exist "%KEEP_DIR%\data.db-shm" goto undo_failed
if exist "%NEW_FILE%" del "%NEW_FILE%" >nul 2>nul
if defined KEEP_DIR rmdir "%KEEP_DIR%" 2>nul
echo.
echo    The restore did not work, so everything was put back.
echo    Nothing was changed. Your data is as it was.
echo.
echo    Make sure the Pharma ERP window is closed, restart the PC,
echo    and try again.
goto finish

:undo_failed
echo.
echo  ------------------------------------------------------------
echo    THE RESTORE DID NOT FINISH. PLEASE READ THIS.
echo.
echo    Your data is safe, but part of it is still in this folder:
echo       "%KEEP_DIR%"
echo.
echo    Do NOT start Pharma ERP now.
echo    Take a photo of this window and send it to the person who
echo    set up the app. They need to move the files named data.db,
echo    data.db-wal and data.db-shm from that folder back into:
echo       "%APP_DIR%"
goto finish

:still_in_use
if exist "%NEW_FILE%" del "%NEW_FILE%" >nul 2>nul
rmdir "%KEEP_DIR%" 2>nul
echo.
echo    Nothing was changed.
echo.
echo    Windows would not let the data file be moved. This means
echo    Pharma ERP, or another program, still has it open.
echo.
echo    Close the Pharma ERP window, wait ten seconds, and run
echo    "Restore backup" again.
goto finish

:keep_failed
if exist "%NEW_FILE%" del "%NEW_FILE%" >nul 2>nul
echo.
echo    Nothing was changed.
echo.
echo    A folder to keep your present data in could not be made:
echo       "%KEEP_DIR%"
echo    Check that the disk is not full, then try again.
goto finish

:copy_failed
if exist "%NEW_FILE%" del "%NEW_FILE%" >nul 2>nul
echo.
echo    Nothing was changed.
echo.
echo    The backup file could not be copied. The disk may be full,
echo    or the backup file may be damaged. Try again, or choose
echo    another backup.
goto finish

:empty_backup
echo.
echo    Nothing was changed.
echo.
echo    That backup file is empty, so it cannot be used.
echo    Run "Restore backup" again and choose another one.
goto finish

:app_running
echo    Pharma ERP is running right now, so nothing was changed.
echo.
echo    A backup cannot be brought back while the app is running.
echo.
echo    What to do:
echo      1. Close the "Pharma ERP" window. Look for it on the
echo         taskbar. Closing it stops the app.
echo      2. Double-click "Restore backup" again.
echo.
echo    If you cannot find that window, restart the PC. If the app
echo    starts by itself after signing in, close its window first.
goto finish

:no_backups
echo    No backups were found, so nothing was changed.
echo.
echo    Backups are kept in this folder:
echo       "%BACKUP_DIR%"
echo    The files are named like  data-2026-01-31.db
echo.
echo    If you saved backups somewhere else, for example on a USB
echo    drive, copy them into that folder and try again.
goto finish

:no_app_files
echo    This file cannot find the rest of the app, so nothing was
echo    changed.
echo.
echo    It must stay inside the "windows" folder of the Pharma ERP
echo    folder. If you opened it from inside a ZIP file, extract the
echo    ZIP file first.
goto finish

:cancelled
echo.
echo    Cancelled. Nothing was changed.
goto finish

:finish
if exist "%LIST_FILE%" del "%LIST_FILE%" >nul 2>nul
echo.
echo    Press any key to close this window.
pause >nul
exit /b 0
