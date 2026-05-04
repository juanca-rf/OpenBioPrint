@echo off
cd /d "%~dp0"

:: Use venv python if available, otherwise fall back to system python
if exist ".venv\Scripts\python.exe" (
    set PYTHON=".venv\Scripts\python.exe"
) else (
    set PYTHON=python
)

echo Iniciando BioPrintOS...
%PYTHON% -m bioprintos.main
if errorlevel 1 (
    echo.
    echo ERROR: No se pudo iniciar BioPrintOS.
    echo Asegurate de haber instalado las dependencias con:  pip install -e .
    pause
)
