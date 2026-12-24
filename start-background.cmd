@echo off
rem Starts AtlasOS without a window. Its log is data\server.log; start.log says what kept it from starting.
cd /d "%~dp0"
if not exist data mkdir data
call "%~dp0start.cmd" > data\start.log 2>&1
