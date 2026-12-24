@echo off
rem Starts AtlasOS, with the Node copy in .tools or the one on PATH. -----
cd /d "%~dp0"
set "NODE=node"
if exist ".tools\node\node.exe" set "NODE=.tools\node\node.exe"
if not exist "apps\web\dist\index.html" (
  echo Building the web app once...
  if exist ".tools\node\npm.cmd" (call ".tools\node\npm.cmd" run build) else (call npm run build)
)
:run
set ATLAS_LOOP=1
"%NODE%" apps\server\src\keeper.ts
if %ERRORLEVEL%==75 goto run
if %ERRORLEVEL%==0 exit /b 0
if %ERRORLEVEL%==3 exit /b 3
rem 75: the keeper has changed and is to be started anew. 0: switched off. 3: AtlasOS runs already.
rem Anything else: the keeper is broken or was ended. The one of the last good version takes over.
rem (No "set" here: it would put ERRORLEVEL back to 0.)
if exist ".scratch\last-good\apps\server\src\keeper.ts" "%NODE%" .scratch\last-good\apps\server\src\keeper.ts
if %ERRORLEVEL%==75 goto run
if %ERRORLEVEL%==0 exit /b 0
if %ERRORLEVEL%==3 exit /b 3
ping -n 11 127.0.0.1 >nul
goto run
