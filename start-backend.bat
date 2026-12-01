@echo off
echo Starting ComplyBase FastAPI backend on http://localhost:8000 ...
if exist "backend\venv\Scripts\python.exe" (
  backend\venv\Scripts\python.exe -m uvicorn main:app --app-dir backend --reload --port 8000
) else (
  python -m uvicorn main:app --app-dir backend --reload --port 8000
)
pause
