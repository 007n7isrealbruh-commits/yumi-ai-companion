@echo off
setlocal
cd /d "%~dp0"

set "PYTHON=%CD%\venv\Scripts\python.exe"

if not exist "%PYTHON%" (
    echo [ERROR] Project virtual environment not found.
    echo Run the setup steps in README.md first.
    pause
    exit /b 1
)

start "Yumi Backend" /D "%CD%" "%PYTHON%" -u -m uvicorn backend.server:app --host 127.0.0.1 --port 8000

set /a attempts=0
:wait_backend
"%PYTHON%" -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=1)" >nul 2>&1
if not errorlevel 1 goto backend_ready
set /a attempts+=1
if %attempts% geq 30 goto backend_failed
"%PYTHON%" -c "import time; time.sleep(1)" >nul 2>&1
goto wait_backend

:backend_ready
start "Yumi Frontend" /D "%CD%" "%PYTHON%" -u frontend_server.py 5500 frontend

set /a attempts=0
:wait_frontend
"%PYTHON%" -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5500/', timeout=1)" >nul 2>&1
if not errorlevel 1 goto frontend_ready
set /a attempts+=1
if %attempts% geq 30 goto frontend_failed
"%PYTHON%" -c "import time; time.sleep(1)" >nul 2>&1
goto wait_frontend

:frontend_ready
start "" "http://127.0.0.1:5500"
exit /b 0

:backend_failed
echo [ERROR] Backend did not become ready at http://127.0.0.1:8000/health.
echo Check the Yumi Backend window for the startup error.
pause
exit /b 1

:frontend_failed
echo [ERROR] Frontend did not become ready at http://127.0.0.1:5500/.
echo Check the Yumi Frontend window for the startup error.
pause
exit /b 1
