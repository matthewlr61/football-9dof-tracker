@echo off
cd /d "%~dp0"
set "ANDROID_HOME=C:\Users\matth\AppData\Local\Android\Sdk"
set "JAVA_HOME=C:\Users\matth\AppData\Local\Android\jdk-21"
set "PATH=%JAVA_HOME%\bin;%ANDROID_HOME%\platform-tools;%PATH%"
echo [1/3] Syncing shared SpiralLab UI from ..\app\ui...
call npm.cmd run sync-ui
echo [2/3] Syncing Capacitor Android project...
call npx.cmd cap sync android
echo [3/3] Building Android APK...
cd android
call gradlew.bat assembleDebug
if %errorlevel% equ 0 (
  echo.
  echo SUCCESS! APK ready at:
  echo   %~dp0android\app\build\outputs\apk\debug\app-debug.apk
)
pause
