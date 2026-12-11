@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   厄尔尼诺微电网 / VPP 极端天气对抗沙盒 正在启动...
echo   启动后请访问: http://127.0.0.1:8000
echo   按 Ctrl+C 可停止服务
echo ============================================================
start "" http://127.0.0.1:8000
".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
pause
