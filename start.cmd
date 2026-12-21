@echo off
rem Starts AtlasOS. Uses the Node copy in .tools if there is one, otherwise the one on PATH.
cd /d "%~dp0"
set "NODE=node"
if exist ".tools\node\node.exe" set "NODE=.tools\node\node.exe"
if not exist "apps\web\dist\index.html" (
  echo Building the web app once...
  if exist ".tools\node\npm.cmd" (call ".tools\node\npm.cmd" run build) else (call npm run build)
)
"%NODE%" apps\server\src\index.ts
