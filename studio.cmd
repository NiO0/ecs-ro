@echo off
rem Starts Studio, the tools for making the game's content, and opens it in the browser.
rem A copy to share brings its own Node (tools\package.mjs).
set "NODE=%~dp0tools\node\node.exe"
if not exist "%NODE%" (
  set "NODE=node"
  where node >nul 2>nul
  if errorlevel 1 (
    echo Studio needs Node 20 or newer. Get it from https://nodejs.org
    pause
    exit /b 1
  )
)
title Studio
"%NODE%" "%~dp0tools\studio\server.mjs" %*
if errorlevel 1 pause
