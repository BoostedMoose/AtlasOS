@echo off
rem Starts AtlasOS; Node from .tools or the PATH.
cd /d "%~dp0"
set "NODE=node"
if exist ".tools\node\node.exe" set "NODE=.tools\node\node.exe"
goto build
rem A start.cmd of an older version that is still running reads on at its old place in this file when its server
rem ends. That place lies in the line of spaces below: switched off (0) it ends, otherwise this version starts.
                                                                   
if %ERRORLEVEL%==0 exit /b 0
goto run
:build
if not exist "apps\web\dist\index.html" if not exist "apps\web\dist-next\index.html" (
  echo Building the web app once...
  if exist ".tools\node\npm.cmd" (call ".tools\node\npm.cmd" run build) else (call npm run build)
)
:run
rem A web app built ahead (apps\web\dist-next) goes live here, while no server runs, so that it never meets an older server.
if exist "apps\web\dist-next\index.html" (
  if exist "apps\web\dist-old" rmdir /s /q "apps\web\dist-old"
  if exist "apps\web\dist" ren "apps\web\dist" dist-old
  if not exist "apps\web\dist" ren "apps\web\dist-next" dist
)
if not exist "apps\web\dist\index.html" if exist "apps\web\dist-old\index.html" ren "apps\web\dist-old" dist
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
