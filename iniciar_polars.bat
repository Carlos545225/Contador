@echo off
cd /d "%~dp0"
title Contador de Laboratorios - Motor Polars (127.0.0.1:8765)
echo Iniciando motor Python + Polars en http://127.0.0.1:8765 ...
".venv\Scripts\python.exe" server.py
pause
