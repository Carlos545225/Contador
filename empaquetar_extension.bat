@echo off
cd /d "%~dp0"
set "OUT=contador-laboratorios-extension.zip"
if exist "%OUT%" del /f /q "%OUT%"
powershell -NoProfile -Command "Compress-Archive -Path 'extension\*' -DestinationPath '%OUT%' -Force"
if exist "%OUT%" (
  echo Listo. Paquete creado: %OUT%
) else (
  echo Error al crear %OUT%.
)
pause
