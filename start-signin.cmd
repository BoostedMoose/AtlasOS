@echo off
rem Starts AtlasOS at the sign-in, without a window (the Windows startup entry runs this). If AtlasOS runs since the
rem computer started (boot-start.ps1), it first waits until that one has stepped aside.
cd /d "%~dp0"
set "NODE=node"
if exist ".tools\node\node.exe" set "NODE=.tools\node\node.exe"
"%NODE%" apps\server\src\modules\autostart\signin.ts
if %ERRORLEVEL%==3 exit /b 0
call "%~dp0start-background.cmd"
