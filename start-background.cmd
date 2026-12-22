@echo off
rem Starts AtlasOS without a window (Settings, Start with the computer): what start.cmd prints goes into data\server.log.
cd /d "%~dp0"
if not exist data mkdir data
call "%~dp0start.cmd" > data\server.log 2>&1
