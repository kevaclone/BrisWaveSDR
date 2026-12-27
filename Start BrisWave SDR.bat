@echo off
rem Starts the local server without a visible window. It stops by itself after BrisWave is closed.
start "BrisWave SDR server" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0serve.ps1"
