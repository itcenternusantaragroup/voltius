@echo off
rem Double-click: get the official Voltius update, re-apply this fork's patches, test, build.
cd /d "%~dp0"
"%ProgramFiles%\Git\bin\bash.exe" scripts/fork-update.sh
echo.
pause
