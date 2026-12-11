@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在重新打包单文件启动器 dist\GridCity_Demo.exe ...
".venv\Scripts\python.exe" -m PyInstaller --noconfirm --clean --onefile --name GridCity_Demo ^
  --add-data "frontend;frontend" ^
  --hidden-import uvicorn.logging ^
  --hidden-import uvicorn.loops ^
  --hidden-import uvicorn.loops.auto ^
  --hidden-import uvicorn.protocols ^
  --hidden-import uvicorn.protocols.http ^
  --hidden-import uvicorn.protocols.http.auto ^
  --hidden-import uvicorn.protocols.http.h11_impl ^
  --hidden-import uvicorn.protocols.websockets ^
  --hidden-import uvicorn.protocols.websockets.auto ^
  --hidden-import uvicorn.lifespan ^
  --hidden-import uvicorn.lifespan.on ^
  --hidden-import scipy._lib.messagestream ^
  --exclude-module tkinter ^
  --exclude-module matplotlib ^
  launcher.py
echo 打包完成！输出位置：dist\GridCity_Demo.exe
pause
