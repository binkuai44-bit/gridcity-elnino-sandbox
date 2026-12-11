"""
厄尔尼诺 3D 城市微电网沙盒 — Windows 独立单文件启动器入口。

功能：
1. 自动探测本机空闲端口（默认从 8000 起），避免端口冲突闪退；
2. 后台启动内嵌 FastAPI + Uvicorn 本地服务；
3. 服务就绪后自动拉起系统默认浏览器进入沙盒；
4. 蓝图存档自动保存在 exe 同级目录的 saves/ 文件夹下，永久留存。
"""

import argparse
import ctypes
import socket
import sys
import threading
import time
import webbrowser
import uvicorn

from backend.main import app


def _setup_console_utf8() -> None:
    """兼容所有 Windows 区域设置 (GBK/Big5/cp1252)，彻底避免控制台打印编码崩溃。"""
    try:
        if sys.platform == "win32":
            ctypes.windll.kernel32.SetConsoleOutputCP(65001)
    except Exception:
        pass
    for stream in (sys.stdout, sys.stderr):
        try:
            if stream and hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def find_free_port(preferred: int = 8000, max_tries: int = 30) -> int:
    for port in range(preferred, preferred + max_tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def open_browser_when_ready(url: str, port: int) -> None:
    for _ in range(40):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                time.sleep(0.25)
                webbrowser.open(url)
                return
        time.sleep(0.2)


def main() -> None:
    _setup_console_utf8()
    parser = argparse.ArgumentParser(description="厄尔尼诺 3D 城市微电网沙盒启动器")
    parser.add_argument("--port", type=int, default=8000, help="首选监听端口")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器（用于自动化测试）")
    args = parser.parse_args()

    try:
        port = find_free_port(args.port)
        url = f"http://127.0.0.1:{port}"

        print("================================================================")
        print("   [GridCity] 厄尔尼诺 3D 城市微电网沙盒 启动成功!")
        print(f"   [主页] 2.5D 城市沙盒:  {url}")
        print(f"   [对照] SCADA 实验室:   {url}/scada")
        print("   [存档] 蓝图保存在本程序同级目录的 saves/ 文件夹中")
        print("   [提示] 游玩期间请保持此窗口开启，直接关闭窗口即可退出程序")
        print("================================================================", flush=True)

        if not args.no_browser:
            t = threading.Thread(target=open_browser_when_ready, args=(url, port), daemon=True)
            t.start()

        uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
    except KeyboardInterrupt:
        print("\n已安全退出。")
    except Exception as exc:
        print(f"\n[错误] 启动失败: {exc}", file=sys.stderr)
        if not args.no_browser:
            input("按回车键退出...")
        sys.exit(1)


if __name__ == "__main__":
    main()
