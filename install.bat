@echo off
setlocal EnableDelayedExpansion
title AI Debug Agent Installer

echo.
echo =========================================
echo   AI Debug Agent - Install / Update
echo =========================================
echo.

set "SETTINGS_FILE=%APPDATA%\AIDebugAgent\settings.txt"
set "DEFAULT_DIR=%USERPROFILE%\AIDebugAgent"
set "DOWNLOADS=%USERPROFILE%\Downloads"

set "INSTALL_DIR="
if exist "%SETTINGS_FILE%" (
    for /f "usebackq delims=" %%a in ("%SETTINGS_FILE%") do set "INSTALL_DIR=%%a"
)
if "!INSTALL_DIR!"=="" set "INSTALL_DIR=%DEFAULT_DIR%"

set "ZIP_FILE="
for %%f in ("%DOWNLOADS%\ai-debug-agent*.zip") do set "ZIP_FILE=%%f"

if "!ZIP_FILE!"=="" (
    echo No archive found in Downloads.
    goto :reload
)

echo Found archive: !ZIP_FILE!
echo.
echo Install folder: !INSTALL_DIR!
set /p "USER_DIR=Press Enter to confirm or type another path: "
if not "!USER_DIR!"=="" set "INSTALL_DIR=!USER_DIR!"

if not exist "%APPDATA%\AIDebugAgent" mkdir "%APPDATA%\AIDebugAgent"
echo !INSTALL_DIR!> "%SETTINGS_FILE%"

if not exist "!INSTALL_DIR!" mkdir "!INSTALL_DIR!"

echo.
echo Extracting archive...
set "RAND_ID=%RANDOM%%RANDOM%"
set "TEMP_DIR=%TEMP%\aidebug_!RAND_ID!"

powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '!ZIP_FILE!' -DestinationPath '!TEMP_DIR!' -Force; Write-Host 'Extracted OK'"

if errorlevel 1 (
    echo ERROR: Failed to extract archive.
    pause
    exit /b 1
)

:: Use PowerShell to find manifest.json directory - handles absolute paths correctly
set "SRC_DIR="
for /f "usebackq delims=" %%f in (`powershell -NoProfile -Command "$f = Get-ChildItem -Path '!TEMP_DIR!' -Recurse -Filter manifest.json | Select-Object -First 1; if ($f) { $f.DirectoryName } else { '' }"`) do (
    set "SRC_DIR=%%f"
)

if "!SRC_DIR!"=="" (
    echo ERROR: manifest.json not found in archive.
    rd /s /q "!TEMP_DIR!" 2>nul
    pause
    exit /b 1
)

echo Source dir: !SRC_DIR!
echo Copying files to !INSTALL_DIR!...

robocopy "!SRC_DIR!" "!INSTALL_DIR!" /E /NFL /NDL /NJH /NJS /NC /NS >nul

:: robocopy exit codes: 0-7 = success, 8+ = error
if errorlevel 8 (
    echo ERROR: robocopy failed.
    pause
    exit /b 1
)

echo Files copied OK.

:: Copy this bat file itself to install folder
copy /y "%~f0" "!INSTALL_DIR!\install.bat" >nul 2>&1

rd /s /q "!TEMP_DIR!" 2>nul

echo.
set /p "DEL_ZIP=Delete archive from Downloads? (Y/N, default=Y): "
if "!DEL_ZIP!"=="" set "DEL_ZIP=Y"
if /i "!DEL_ZIP!"=="Y" (
    del "!ZIP_FILE!" 2>nul
    echo Archive deleted.
)

:reload
echo.
echo Opening chrome://extensions/ ...
start "" chrome "chrome://extensions/"
echo.
echo Done! Find AI Debug Companion and click the reload button (arrow icon).
echo.
pause
