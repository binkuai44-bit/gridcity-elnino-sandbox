# ⚡ GridCity · 厄尔尼诺城市微电网 3D 沙盒 (`gridcity-elnino-sandbox`)

一个面向电气工程与自动化方向的 **3D 上帝视角城市微电网规划、交流潮流仿真与极端天气对抗沙盒**。
在基于水力侵蚀生成的真 3D 山川地形上，规划风电、光伏、水电、抽水蓄能、燃机、电化学储能、无功补偿与 35kV 输电环网，直面超强厄尔尼诺（El Niño）引发的 **41℃+ 极端热浪、强对流积雨云遮光、伏旱枯水期与静稳无风酷热夜**。

---

## ✨ 核心特性

- **🏔 真 3D 水力侵蚀地形与写实工业 PBR 精模**
  - 基于 Three.js WebGL 渲染 6× 超采样水力侵蚀山谷、Catmull-Rom 蜿蜒河道与动态跌水水雾，支持 360° 轨道旋转与 24h 昼夜光照。
  - **13 类纯程序化写实 PBR 设施模型**（Canvas 动态生成波纹钢板、红白航空警示烟囱、晶硅光伏网格、医院红十字与 `H` 停机坪、三柱干式空心电抗器线圈、户外电容塔架、主变龙门构架与散热片等）。
  - **Lv.2 跨格扩建占地机制 (`1×1 → 1×2`)**：大型厂站（变电站、燃机、储能、光伏、水电、抽蓄）升级需向相邻合法空地扩占 1 格并长出二期实体（双主变 + 铜母线桥、双曲自然通风冷却塔、二期储能方阵），倒逼前期选址预留远景扩建用地。
- **⚡ 分级交流潮流求解与真实线损经济学**
  - **游戏经营模式（7 天逐日升级挑战）**：真实资金与分时电价（TOU）套利、$I^2R$ 输电线损实时核算、4 阶段电力科技解锁、6 步新手任务链、黄金地形选址暴击与异常点击平滑飞镜特写。
  - **专业研究模式**：开放极坐标全交流牛顿-拉夫逊法（`AC-NR`）+ 发散预警与低电压减载（`UVLS`）、最大/最小运行方式、涨/平/枯水期调度分工、OLTC/电容器/电抗器调压以及 `/scada` 单母线 PID vs SciPy MPC 24h 控制实验室。
  - **输电线多重工程改造**：支持双回线增容、双分裂导线降阻、35kV 升压主干线（按真实电压等级约束终端节点）。
- **📱 全端兼容（PC + 平板 + 手机横屏触控）**
  - 手机/平板竖屏自动弹出横屏引导遮罩；手机横屏采用分级折叠 HUD、单行滑动建造栏、双指捏合缩放/扭转旋转/上下调俯仰角，以及触屏专属**两段式选址确认建造**防误触机制。
- **📦 零安装纯离线单文件版**
  - `dist/GridCity_Demo.html`（约 `1.05 MB`）内联了全部前端引擎、潮流计算与 Three.js，不依赖网络与后端服务，电脑/手机浏览器直接打开即可游玩。

---

## 🚀 快速体验

### 方式一：零安装直接游玩（推荐）
直接用现代浏览器（Chrome / Edge / Safari）打开仓库中的单文件版本即可运行：
- **主沙盒（游戏模式 + 专业模式）**：`dist/GridCity_Demo.html`
- **3D 设施三风格建模对比展厅**：`dist/GridCity_ModelDemo.html`

### 方式二：启动本地完整 Web 服务（含 `/scada` Python SciPy MPC 实验室）
```bash
# 1. 创建并激活 Python 3.10+ 虚拟环境，安装依赖
pip install -r requirements.txt

# 2. 启动本地服务
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```
启动后浏览器访问：
- `http://127.0.0.1:8000/` —— 3D 城市微电网沙盒（游戏模式 + 专业模式）
- `http://127.0.0.1:8000/scada` —— 经典 SCADA 单母线 50Hz 频率与 PID vs MPC 24h 对抗实验室
- `http://127.0.0.1:8000/model-demo` —— 3D 设施三风格建模对比展厅

---

## 📁 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `frontend/city.html` / `css/city.css` / `js/city_app.js` | 3D 城市微电网主界面、双模式交互与移动端横屏适配 |
| `frontend/js/sim_engine_browser.js` | 纯前端电力系统仿真引擎（FDLF / AC-NR 潮流、线损、经济账本、水火风光储调度） |
| `frontend/js/iso_engine.js` | Three.js 真 3D 水力侵蚀地形、13 类写实 PBR 模型、天气与故障雷击特效引擎 |
| `frontend/js/sfx_engine.js` / `tutorial.js` | Web Audio 零素材程序化音效、智能诊断顾问与交互式引导 |
| `frontend/model_demo.html` / `js/model_demo.js` | 3D 设施 A/B/C 三风格对比展厅 |
| `backend/` | FastAPI 服务端、`SciPy HiGHS` MPC 控制器与 `/scada` 单母线仿真后端 |
| `dist/GridCity_Demo.html` | 打包好的纯离线零 CDN 单文件版（可直接发送给手机/电脑浏览器打开） |
| `ROADMAP.md` | 后续迭代规划（市民满意度与段位成绩单、城市随机扩张新负荷等） |

---

## 📜 开源协议与第三方致谢 (License & Acknowledgements)

本项目代码采用 **[MIT License](./LICENSE)** 开源。

### 内嵌 / 依赖的第三方开源项目
- **[Three.js](https://github.com/mrdoob/three.js)** (`r147`, Copyright © 2010-2022 Three.js Authors, **MIT License**)：本项目于 `frontend/js/vendor/three.min.js` 及离线单文件 HTML 中内嵌了其 UMD 构建并完整保留原始 MIT 版权头。
- **Python 服务端依赖**（通过 `requirements.txt` 安装，未在仓库内打包源码）：
  - [FastAPI](https://github.com/fastapi/fastapi) (MIT License)
  - [Uvicorn](https://github.com/encode/uvicorn) (BSD-3-Clause License)
  - [NumPy](https://github.com/numpy/numpy) (BSD-3-Clause License)
  - [SciPy](https://github.com/scipy/scipy) (BSD-3-Clause License)

### 算法与设计灵感致谢
本项目全部潮流求解、水力侵蚀地形与 3D 建模代码均为原生原创编写，以下优秀开源项目在工程架构与算法思路上提供了宝贵参考：
- [PYPOWER](https://github.com/rwl/PYPOWER) & [pandapower](https://github.com/e2nIEE/pandapower)（交流牛顿-拉夫逊潮流方程与电力系统建模思路）
- [Sebastian Lague / Hydraulic-Erosion](https://github.com/SebLague/Hydraulic-Erosion)（粒子水滴水力侵蚀地形算法思路）
- [dgreenheck / simcity-threejs-clone](https://github.com/dgreenheck/simcity-threejs-clone)（Three.js 3D 城市网格建筑展示参考）
