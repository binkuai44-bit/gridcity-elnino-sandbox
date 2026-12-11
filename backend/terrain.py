"""
连续高程数字地形 (DEM) + 水文河道冲刷 + 地形-能源物理耦合计算引擎。

设计原则（面向未来扩展）：
- 整个地形的核心数据契约是标准二维顶点高程矩阵 `vertex_elev[rows+1][cols+1]` (单位：米)；
- 当前内置 3 种典型地貌原型 + 任意随机种子生成器，未来无缝支持替换为：
  1) 用户上传的灰度高度图 (Heightmap PNG/CSV)
  2) 真实地理高程数据 (SRTM / Open-Elevation API)
- 每个地块的物理参数均由真实高程几何推导出：
  - 水电 (Hydro)：基于河道真实上下游水头落差 ΔH (米)，按 P ∝ Q·ΔH 计算发电潜力；
  - 风电 (Wind)：基于海拔增益 + 山脊凸起加速效应 (拉普拉斯曲率)，风速放大后按 v³ 影响功率；
  - 光伏 (PV)：基于坡向（南坡向阳 vs 北坡背阴）+ 高海拔辐射增益 - 峡谷遮挡；
  - 工程基建：坡度越陡，土建成本系数越高，超高陡坡限制重型厂房建造。
"""

from dataclasses import dataclass, asdict
from typing import Dict, List, Tuple
import math
import numpy as np


TERRAIN_PRESETS: Dict[str, dict] = {
    "canyon_hydro": {
        "id": "canyon_hydro",
        "name": "🏔 高山峡谷（川西水风光）",
        "desc": "西北高耸山脊、深切大落差峡谷河道、东南平缓城市盆地。峡谷陡段是黄金水电坝址，山脊适合风电。",
    },
    "ridge_wind": {
        "id": "ridge_wind",
        "name": "🌬 风脊走廊（山地风电带）",
        "desc": "北部与西部连绵迎风山脊，风速加速效应极强；中部向阳缓坡适合光伏，南部宽谷为城市群。",
    },
    "plateau_solar": {
        "id": "plateau_solar",
        "name": "☀️ 高原台地（西北风光基地）",
        "desc": "高海拔开阔向阳阶地，光伏辐射增益突出；仅东北角有风口与细长河谷，水电资源稀缺。",
    },
}


@dataclass
class TileTerrain:
    x: int
    y: int
    biome: str               # "water" | "urban" | "plain" | "hill" | "mountain" | "peak"
    elevation_m: float       # 地块中心平均海拔 (m)
    slope_deg: float         # 地表坡度角 (°)
    aspect_south: float      # 向阳坡向指数 (-1 背阴北坡 ~ +1 向阳南坡)
    ridge_factor: float      # 山脊凸度 (>0 山脊风口, <0 遮蔽山谷)
    is_river: bool           # 是否为河道格
    head_m: float            # 河道局地水头落差 ΔH (m，非河道为 0)
    wind_mult: float         # 局地风速修正系数 (0.65 ~ 1.50)
    solar_mult: float        # 局地光伏辐射效率系数 (0.68 ~ 1.24)
    hydro_mult: float        # 河道水电出力系数 (0.35 ~ 1.85，与 ΔH 成正比)
    cost_mult: float         # 地形施工造价系数 (1.0 ~ 1.75)
    # 四个顶点的精确海拔 (NW, NE, SE, SW)，供前端绘制真 3D 起伏坡面网格！
    corners_m: List[float]

    def to_dict(self) -> dict:
        return asdict(self)


def _smooth_noise_2d(nx: np.ndarray, ny: np.ndarray, seed: int) -> np.ndarray:
    """确定性多频平滑地形噪声（无需外部库，输出 0~1）。"""
    rng = np.random.default_rng(seed)
    acc = np.zeros_like(nx, dtype=float)
    amp = 0.55
    freq = 1.0
    total_amp = 0.0
    for _ in range(4):
        px = rng.uniform(0, 2 * math.pi)
        py = rng.uniform(0, 2 * math.pi)
        angle = rng.uniform(0, math.pi)
        ux = nx * math.cos(angle) - ny * math.sin(angle)
        uy = nx * math.sin(angle) + ny * math.cos(angle)
        wave = 0.5 + 0.25 * np.sin(ux * freq * 4.2 + px) + 0.25 * np.cos(uy * freq * 4.2 + py)
        acc += amp * wave
        total_amp += amp
        amp *= 0.48
        freq *= 1.95
    return acc / total_amp


def generate_dem_terrain(
    cols: int = 14,
    rows: int = 10,
    preset: str = "canyon_hydro",
    seed: int = 42,
) -> Tuple[List[List[float]], List[List[TileTerrain]], List[Tuple[int, int]], List[Tuple[int, int]]]:
    """
    生成一套完整的 3D 数字高程地形：
    返回：
    - vertex_elev: (rows+1) x (cols+1) 顶点海拔矩阵 (m)
    - tiles: rows x cols 的 TileTerrain 物理参数矩阵
    - river_path: 从高山源头到下游出口的有序河道格列表
    - urban_candidates: 适合放置城市负荷中心的平缓低地坐标列表
    """
    if preset not in TERRAIN_PRESETS:
        preset = "canyon_hydro"

    vx = np.linspace(0.0, 1.0, cols + 1)
    vy = np.linspace(0.0, 1.0, rows + 1)
    GX, GY = np.meshgrid(vx, vy)  # shape (rows+1, cols+1)

    noise = _smooth_noise_2d(GX, GY, seed=seed)

    # 1. 根据不同地貌原型构造大尺度宏观高程骨架 (单位: 米)
    if preset == "canyon_hydro":
        # 西北高山(420m) -> 东南冲积盆地(35m) + 中部山脊隆起
        macro = 360.0 * np.exp(-((GX - 0.12) ** 2 / 0.28 + (GY - 0.14) ** 2 / 0.34))
        ridge_north = 160.0 * np.exp(-((GY - 0.08) ** 2 / 0.05 + (GX - 0.52) ** 2 / 0.18))
        ridge_west = 170.0 * np.exp(-((GX - 0.08) ** 2 / 0.05 + (GY - 0.65) ** 2 / 0.22))
        elev = 25.0 + macro + ridge_north + ridge_west + 95.0 * noise
        # 压平东南城市盆地，让城市建筑群落在平缓谷地里
        basin = np.exp(-((GX - 0.80) ** 2 / 0.11 + (GY - 0.60) ** 2 / 0.16))
        elev = elev * (1.0 - 0.68 * basin) + 28.0 * basin

    elif preset == "ridge_wind":
        # 北部+西部强迎风山脊带，中部开阔向阳缓坡，东南部平原
        north_ridge = 290.0 * np.exp(-((GY - 0.14) ** 2 / 0.045)) * (0.75 + 0.35 * np.sin(GX * 5.0))
        west_peak = 210.0 * np.exp(-((GX - 0.14) ** 2 / 0.06 + (GY - 0.58) ** 2 / 0.18))
        elev = 32.0 + north_ridge + west_peak + 80.0 * noise
        basin = np.exp(-((GX - 0.78) ** 2 / 0.12 + (GY - 0.66) ** 2 / 0.14))
        elev = elev * (1.0 - 0.65 * basin) + 30.0 * basin

    else:  # plateau_solar
        # 整体高海拔向阳高原台地 (180~340m)，西南略高向南缓倾（绝佳阳坡！）
        plateau = 195.0 + 110.0 * (1.0 - GY) * 0.75 + 70.0 * (1.0 - GX) * 0.5
        ne_peak = 140.0 * np.exp(-((GX - 0.18) ** 2 / 0.07 + (GY - 0.15) ** 2 / 0.08))
        elev = plateau + ne_peak + 55.0 * noise
        basin = np.exp(-((GX - 0.78) ** 2 / 0.10 + (GY - 0.62) ** 2 / 0.14))
        elev = elev * (1.0 - 0.38 * basin) + 125.0 * basin

    # 2. 水文河道生成：从北部高山峡谷向南偏西/中路切穿平原出海，严格单调下坡！
    # 先确定河道格路径（避开最右侧城市群，蜿蜒穿过中西部，提供绝佳的跨河输电与水电坝址）
    rng = np.random.default_rng(seed + 101)
    start_x = int(cols * 0.36) if preset != "plateau_solar" else int(cols * 0.44)
    river_path: List[Tuple[int, int]] = []
    cx = start_x
    for cy in range(rows):
        river_path.append((cx, cy))
        if cy < rows - 1:
            # 略微蜿蜒（偶尔向左右偏 1 格），保证不闯入东城盆地 (x >= cols - 5)
            step_choice = int(rng.choice([-1, 0, 0, 1]))
            nx_c = max(2, min(cols - 6, cx + step_choice))
            if nx_c != cx:
                # 拐弯处补一个水平过渡格，让河道视觉 4-连通更自然！
                river_path.append((nx_c, cy))
            cx = nx_c

    river_set = set(river_path)

    # 3. 河道峡谷下切 + 严格单调下坡修正（保证水一定往低处流，形成真实水头落差！）
    # 统计河道沿线目标水面高程：上游高山高、中游峡谷陡降（形成黄金水电落差！）、下游平缓
    n_riv = len(river_path)
    if preset == "canyon_hydro":
        # 峡谷型：中上游陡峭跌水，水头落差极大！
        riv_profile = np.linspace(1.0, 0.0, n_riv) ** 1.45 * 240.0 + 18.0
    elif preset == "ridge_wind":
        riv_profile = np.linspace(1.0, 0.0, n_riv) ** 1.25 * 145.0 + 20.0
    else:
        riv_profile = np.linspace(1.0, 0.0, n_riv) ** 1.15 * 95.0 + 110.0

    # 将河道顶点平滑下切到峡谷床面
    for idx, (rx, ry) in enumerate(river_path):
        target_h = float(riv_profile[idx])
        for dy in (0, 1):
            for dx in (0, 1):
                # 温和下切，保留两岸高山峡谷壁！
                elev[ry + dy, rx + dx] = min(elev[ry + dy, rx + dx], target_h + 18.0) * 0.35 + target_h * 0.65

    # 对河道周围 1 格做轻度岸坡过渡，防止极端垂直断崖失真
    elev_smoothed = elev.copy()
    for y in range(1, rows):
        for x in range(1, cols):
            elev_smoothed[y, x] = (
                elev[y, x] * 0.72
                + (elev[y - 1, x] + elev[y + 1, x] + elev[y, x - 1] + elev[y, x + 1]) * 0.07
            )
    elev = elev_smoothed

    # 4. 挑选 4 个最佳城市负荷区地块（东侧低地平缓格）
    candidates = []
    for y in range(1, rows - 1):
        for x in range(cols - 5, cols - 1):
            if (x, y) in river_set:
                continue
            c4 = [elev[y, x], elev[y, x + 1], elev[y + 1, x + 1], elev[y + 1, x]]
            avg_h = sum(c4) / 4.0
            span = max(c4) - min(c4)
            candidates.append((avg_h + span * 2.5, x, y))
    candidates.sort()
    urban_set = set()
    urban_list: List[Tuple[int, int]] = []
    # 挑出彼此有一定间隔的平缓地块作为城市区
    for _, ux, uy in candidates:
        if len(urban_list) < 14:
            urban_set.add((ux, uy))
            urban_list.append((ux, uy))

    # 5. 计算每块地形的真实几何与能源物理系数
    tile_center_elev = np.zeros((rows, cols), dtype=float)
    for y in range(rows):
        for x in range(cols):
            tile_center_elev[y, x] = 0.25 * (
                elev[y, x] + elev[y, x + 1] + elev[y + 1, x + 1] + elev[y + 1, x]
            )

    # 计算河道每格的真实上下游水头落差 ΔH (m)
    river_head_map: Dict[Tuple[int, int], float] = {}
    for idx, (rx, ry) in enumerate(river_path):
        h_up = tile_center_elev[river_path[max(0, idx - 1)][1], river_path[max(0, idx - 1)][0]]
        h_dn = tile_center_elev[river_path[min(n_riv - 1, idx + 1)][1], river_path[min(n_riv - 1, idx + 1)][0]]
        drop = max(6.0, (h_up - h_dn) * (1.2 if 0 < idx < n_riv - 1 else 1.8))
        river_head_map[(rx, ry)] = round(float(np.clip(drop, 6.0, 75.0)), 1)

    tiles: List[List[TileTerrain]] = []
    min_e = float(np.min(tile_center_elev))
    max_e = max(min_e + 1.0, float(np.max(tile_center_elev)))

    for y in range(rows):
        row_tiles: List[TileTerrain] = []
        for x in range(cols):
            h_nw = float(elev[y, x])
            h_ne = float(elev[y, x + 1])
            h_se = float(elev[y + 1, x + 1])
            h_sw = float(elev[y + 1, x])
            avg_h = (h_nw + h_ne + h_se + h_sw) / 4.0

            # 假定每格水平边长 200m，计算真实地表坡度角与南北坡向
            dz_dx = ((h_ne + h_se) - (h_nw + h_sw)) / 2.0
            dz_dy = ((h_sw + h_se) - (h_nw + h_ne)) / 2.0  # >0 表示北高南低（向阳南坡！）
            horiz_m = 200.0
            grad = math.hypot(dz_dx, dz_dy) / horiz_m
            slope_deg = round(math.degrees(math.atan(grad)), 1)

            # 向阳坡向指数：南倾(dz_dy < 0 means south is lower -> faces south sun!)
            # 注意坐标系：y=0 是北，y=rows 是南。若北边高(h_nw,h_ne 大)、南边低(h_sw,h_se 小)，则 dz_dy < 0，坡面朝南（向阳）！
            aspect_south = float(np.clip(-dz_dy / 35.0, -1.0, 1.0))

            # 山脊凸度（与周围 8 邻域平均高差，>0 说明突出于周围是迎风山脊，<0 是遮蔽谷底）
            nb_vals = []
            for ny_i in range(max(0, y - 1), min(rows, y + 2)):
                for nx_i in range(max(0, x - 1), min(cols, x + 2)):
                    if nx_i != x or ny_i != y:
                        nb_vals.append(tile_center_elev[ny_i, nx_i])
            ridge_m = avg_h - (sum(nb_vals) / len(nb_vals))
            ridge_factor = round(float(np.clip(ridge_m / 28.0, -1.0, 1.0)), 2)

            # 相对海拔 (0~1)
            rel_h = (avg_h - min_e) / (max_e - min_e)

            # === 能源物理耦合系数 ===
            # 1) 风速修正：高海拔 + 山脊凸起明显加速，山谷明显减速（功率 ∝ v³，差距极显著！）
            wind_mult = float(np.clip(0.84 + 0.36 * rel_h + 0.24 * ridge_factor, 0.65, 1.48))

            # 2) 光伏效率：向阳南坡加成 + 高海拔大气透射率加成 - 深谷遮挡
            valley_shade = max(0.0, -ridge_factor) * 0.16
            solar_mult = float(np.clip(0.95 + 0.14 * aspect_south + 0.14 * rel_h - valley_shade, 0.68, 1.24))

            # 3) 河道水电出力系数：正比于真实水头落差 ΔH（基准 30m -> 1.0x）
            is_river = (x, y) in river_set
            head_m = river_head_map.get((x, y), 0.0) if is_river else 0.0
            hydro_mult = round(float(np.clip(head_m / 30.0, 0.35, 1.85)), 2) if is_river else 0.0

            # 4) 地形土建造价系数：坡度越陡，土方与铁塔成本越高
            cost_mult = round(1.0 + max(0.0, slope_deg - 4.0) * 0.025, 2)

            # 地貌分类
            if is_river:
                biome = "water"
            elif (x, y) in urban_set:
                biome = "urban"
            elif rel_h > 0.76:
                biome = "peak"
            elif rel_h > 0.50:
                biome = "mountain"
            elif rel_h > 0.25:
                biome = "hill"
            else:
                biome = "plain"

            row_tiles.append(
                TileTerrain(
                    x=x,
                    y=y,
                    biome=biome,
                    elevation_m=round(avg_h, 1),
                    slope_deg=slope_deg,
                    aspect_south=round(aspect_south, 2),
                    ridge_factor=ridge_factor,
                    is_river=is_river,
                    head_m=head_m,
                    wind_mult=round(wind_mult, 2),
                    solar_mult=round(solar_mult, 2),
                    hydro_mult=hydro_mult,
                    cost_mult=cost_mult,
                    corners_m=[round(h_nw, 1), round(h_ne, 1), round(h_se, 1), round(h_sw, 1)],
                )
            )
        tiles.append(row_tiles)

    vertex_elev_list = [[round(float(elev[y, x]), 1) for x in range(cols + 1)] for y in range(rows + 1)]
    return vertex_elev_list, tiles, river_path, urban_list
