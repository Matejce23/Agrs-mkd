@echo off
REM One-click: stage everything, commit as "small fixes", push to GitHub (Render auto-deploys).
cd /d "%~dp0"

echo Staging changes...
git add -A

echo Committing...
git commit -m "small fixes"
if errorlevel 1 echo (nothing to commit - pushing anyway)

echo Pushing to GitHub...
git push

echo.
echo Done.
pause
