@echo off
setlocal
set "PYTHON_EXE="

if exist "%~dp0.venv\Scripts\python.exe" (
    "%~dp0.venv\Scripts\python.exe" -c "import markitdown" >nul 2>&1
    if not errorlevel 1 set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"
)

if not defined PYTHON_EXE if defined APPDATA if exist "%APPDATA%\uv\tools\markitdown\Scripts\python.exe" (
    "%APPDATA%\uv\tools\markitdown\Scripts\python.exe" -c "import markitdown" >nul 2>&1
    if not errorlevel 1 set "PYTHON_EXE=%APPDATA%\uv\tools\markitdown\Scripts\python.exe"
)

if not defined PYTHON_EXE (
    where python >nul 2>&1
    if not errorlevel 1 (
        python -c "import markitdown" >nul 2>&1
        if not errorlevel 1 set "PYTHON_EXE=python"
    )
)

if not defined PYTHON_EXE (
    echo Could not find a Python environment with 'markitdown' installed.
    echo See README.md for setup instructions.
    pause
    exit /b 1
)

"%PYTHON_EXE%" "%~dp0server.py" %*
if errorlevel 1 pause
