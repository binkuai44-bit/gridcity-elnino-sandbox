"""
2.5D 上帝视角城市微电网沙盒 —— 3D 地形 DEM + 涨枯水期水库调节 + 完整 P-f / Q-V 潮流引擎。

核心电力系统分析与调度特性：
1. 水文水期系统 (auto 随四季联动 / wet 涨水期 / normal 平水期 / dry 枯水期)：
   - 涨水期 (丰水期)：入库流量大，默认水电「扛基荷满发」避免溢洪弃水，燃机「担调峰」；
   - 枯水期：入库来水锐减，默认燃机「扛稳态基荷」，水电切换为「调峰调频 (AGC)」——低谷蓄水、尖峰开闸，发挥水轮机极快爬坡与调频优势！
2. 真实水库库容动力学：
   - W(t+1) = W(t) + (P_inflow - P_out) * dt，含 10% 死水位限制与 100% 溢洪弃水统计；
3. 抽水蓄能电站 (pumped_hydro)：
   - 需建于高落差河道 (ΔH >= 25m)，低谷抽水蓄能、高峰放水快速调峰调频；
4. 完整有功频率 (P-f) 与无功电压 (Q-V) 调控：
   - 机组工种角色 (baseload 扛基荷 / peaking 调峰调频 / manual 手动定出力)
   - 并联电容器 (+Q)、并联电抗器 (-Q)、同步机励磁无功 (±Q)、变电站 OLTC 分接头
   - 四季气候 + 最大/最小运行方式。
"""

from dataclasses import dataclass, asdict
from datetime import datetime
from pathlib import Path
import sys
from typing import Dict, List, Optional, Tuple
import json
import math
import re
import uuid
import numpy as np

from .terrain import TERRAIN_PRESETS, TileTerrain, generate_dem_terrain


GRID_COLS = 14
GRID_ROWS = 10
TILE_AREA_KM2 = 0.04  # 每格边长 200m -> 0.04 km²

MAP_SIZES: Dict[str, dict] = {
    "small": {
        "id": "small",
        "name": "📐 5.6 km² (14×10 紧凑)",
        "cols": 14,
        "rows": 10,
        "area_km2": 5.6,
    },
    "medium": {
        "id": "medium",
        "name": "📐 9.4 km² (18×13 标准)",
        "cols": 18,
        "rows": 13,
        "area_km2": 9.4,
    },
    "large": {
        "id": "large",
        "name": "📐 14.1 km² (22×16 广袤)",
        "cols": 22,
        "rows": 16,
        "area_km2": 14.1,
    },
}

if getattr(sys, "frozen", False):
    # 单文件 exe 运行时，存档持久化保存在 exe 同级的 saves/ 目录（退出不丢失！）
    SAVES_DIR = Path(sys.executable).resolve().parent / "saves"
else:
    SAVES_DIR = Path(__file__).resolve().parent.parent / "saves"

SEASONS: Dict[str, dict] = {
    "spring": {
        "id": "spring",
        "name": "🌸 春季",
        "default_hydro_regime": "normal",
        "base_temp_c": 18.0,
        "temp_swing_c": 5.0,
        "solar_mult": 0.96,
        "day_start": 6.0,
        "day_end": 18.8,
        "wind_mult": 1.24,
        "load_mult": 0.82,
        "load_pf": 0.92,
        "desc": "春风充沛、平水来水、负荷较轻，夜间易现轻载过电压（需投并联电抗器）",
    },
    "summer": {
        "id": "summer",
        "name": "☀️ 夏季",
        "default_hydro_regime": "wet",
        "base_temp_c": 27.0,
        "temp_swing_c": 5.8,
        "solar_mult": 1.12,
        "day_start": 5.4,
        "day_end": 19.6,
        "wind_mult": 0.95,
        "load_mult": 1.08,
        "load_pf": 0.84,
        "desc": "常规为夏季涨水期；若手动叠加强厄尔尼诺+枯水期，可复现极端夏旱限电工况",
    },
    "autumn": {
        "id": "autumn",
        "name": "🍂 秋季",
        "default_hydro_regime": "normal",
        "base_temp_c": 19.5,
        "temp_swing_c": 5.2,
        "solar_mult": 0.92,
        "day_start": 6.2,
        "day_end": 18.2,
        "wind_mult": 1.05,
        "load_mult": 0.86,
        "load_pf": 0.91,
        "desc": "秋高气爽，风光电均衡、来水平稳，适合常规基准测试",
    },
    "winter": {
        "id": "winter",
        "name": "❄️ 冬季",
        "default_hydro_regime": "dry",
        "base_temp_c": 2.0,
        "temp_swing_c": 4.8,
        "solar_mult": 0.64,
        "day_start": 7.3,
        "day_end": 17.2,
        "wind_mult": 1.18,
        "load_mult": 1.02,
        "load_pf": 0.93,
        "desc": "进入冬季枯水期！来水锐减，建议燃机扛基荷、水电转为低谷蓄水+高峰调峰调频",
    },
}

HYDRO_REGIMES: Dict[str, dict] = {
    "auto": {
        "id": "auto",
        "name": "🌊 水期:随四季",
        "inflow_ratio": None,
        "desc": "按当前季节自动联动水文期（夏涨/春秋平/冬枯）并叠加合理自然波动",
    },
    "wet": {
        "id": "wet",
        "name": "🌊 涨水期 (丰水)",
        "inflow_ratio": 1.12,
        "desc": "来水极丰！默认水电扛基荷满发防弃水，燃机/储能承担调峰调频",
    },
    "normal": {
        "id": "normal",
        "name": "⚖ 平水期",
        "inflow_ratio": 0.68,
        "desc": "来水适中，水电与燃机均衡配合运行",
    },
    "dry": {
        "id": "dry",
        "name": "🏜 枯水期 (枯水)",
        "inflow_ratio": 0.28,
        "desc": "来水稀缺！默认燃机扛稳态基荷，水电切入调峰调频（低谷蓄水、尖峰快响顶峰）",
    },
}

OP_MODES: Dict[str, dict] = {
    "normal": {
        "id": "normal",
        "name": "🔄 日常运行",
        "desc": "按 24 小时自然负荷曲线与季节气候连续演进",
    },
    "max_mode": {
        "id": "max_mode",
        "name": "🔺 最大运行方式",
        "desc": "极限尖峰重载 (×1.32) + 低功率因数，线路易过载、受端易欠压 (<0.95 p.u.)",
    },
    "min_mode": {
        "id": "min_mode",
        "name": "🔻 最小运行方式",
        "desc": "极轻低谷负荷 (×0.34) + 低惯量 + 长线充电无功过剩，受端易过压 (>1.05 p.u.)",
    },
}

BUILDING_CATALOG: Dict[str, dict] = {
    "pv": {
        "type": "pv",
        "name": "光伏电站",
        "category": "gen",
        "rated_kw": 220.0,
        "q_max_kvar": 60.0,
        "capex_wan": 110,
        "max_slope": 22.0,
        "desc": "向阳南坡与高原加成显著，受头顶移动乌云与季节日照时长影响",
    },
    "wind": {
        "type": "wind",
        "name": "风力发电",
        "category": "gen",
        "rated_kw": 200.0,
        "q_max_kvar": 60.0,
        "capex_wan": 140,
        "max_slope": 36.0,
        "desc": "山脊迎风面风速加速 (P∝v³)，春秋风力最旺，可适应山地坡度",
    },
    "hydro": {
        "type": "hydro",
        "name": "调节水电站",
        "category": "gen",
        "rated_kw": 220.0,
        "reservoir_kwh": 920.0,
        "q_max_kvar": 160.0,
        "capex_wan": 180,
        "max_slope": 45.0,
        "desc": "仅限河道建造，自带调节水库：涨水期扛基荷防弃水，枯水期低谷蓄水+尖峰快响调峰调频",
    },
    "pumped_hydro": {
        "type": "pumped_hydro",
        "name": "抽水蓄能",
        "category": "storage",
        "rated_kw": 240.0,
        "capacity_kwh": 1100.0,
        "q_max_kvar": 180.0,
        "min_head_m": 22.0,
        "capex_wan": 230,
        "max_slope": 45.0,
        "desc": "需建于高落差河道 (ΔH≥22m)：低谷/丰水抽水蓄能，尖峰放水快速调峰调频 + 强同步惯量",
    },
    "gt": {
        "type": "gt",
        "name": "燃气电厂",
        "category": "gen",
        "rated_kw": 320.0,
        "q_max_kvar": 220.0,
        "capex_wan": 240,
        "max_slope": 16.0,
        "desc": "同步主力电源（爬坡较慢）：枯水期适合稳扛基荷，支持手动调 P 与励磁无功 Q",
    },
    "bess": {
        "type": "bess",
        "name": "储能电站",
        "category": "storage",
        "rated_kw": 220.0,
        "capacity_kwh": 660.0,
        "q_max_kvar": 140.0,
        "capex_wan": 160,
        "max_slope": 18.0,
        "desc": "毫秒级充放平抑乌云骤降，并可兼作 SVG 提供快速无功支撑",
    },
    "capacitor": {
        "type": "capacitor",
        "name": "并联电容器",
        "category": "reactive",
        "rated_kw": 0.0,
        "step_kvar": 85.0,
        "capex_wan": 38,
        "max_slope": 24.0,
        "desc": "发出容性无功 (+Q)，专治最大运行方式/夏季重载引起的末端低电压 (<0.95 p.u.)",
    },
    "reactor": {
        "type": "reactor",
        "name": "并联电抗器",
        "category": "reactive",
        "rated_kw": 0.0,
        "step_kvar": -85.0,
        "capex_wan": 42,
        "max_slope": 24.0,
        "desc": "吸收多余容性无功 (-Q)，专治最小运行方式/轻载长线费兰蒂过电压 (>1.05 p.u.)",
    },
    "substation": {
        "type": "substation",
        "name": "变电站枢纽",
        "category": "grid",
        "rated_kw": 0.0,
        "capex_wan": 45,
        "max_slope": 28.0,
        "desc": "输电汇流与环网节点，内置有载调压分接头 (OLTC Tap 0.95~1.05)",
    },
    "residential": {
        "type": "residential",
        "name": "居民区",
        "category": "load",
        "base_kw": 155.0,
        "capex_wan": 0,
        "max_slope": 20.0,
        "priority": 1,
        "desc": "夏季空调感性无功激增，支持柔性需求侧削峰",
    },
    "commercial": {
        "type": "commercial",
        "name": "商业中心",
        "category": "load",
        "base_kw": 215.0,
        "capex_wan": 0,
        "max_slope": 20.0,
        "priority": 2,
        "desc": "午间与晚高峰重负荷中心，对母线电压敏感",
    },
    "hospital": {
        "type": "hospital",
        "name": "中心医院",
        "category": "load",
        "base_kw": 145.0,
        "capex_wan": 0,
        "max_slope": 20.0,
        "priority": 3,
        "desc": "一级保电生命线负荷，断电将触发最高事故告警",
    },
}


@dataclass
class GridNode:
    id: str
    x: int
    y: int
    btype: str
    label: str = ""
    capex_wan: int = 0
    site_eff_pct: float = 100.0

    # === 有功物理状态 ===
    output_kw: float = 0.0
    avail_kw: float = 0.0
    demand_kw: float = 0.0
    served_kw: float = 0.0
    shed_kw: float = 0.0
    dr_kw: float = 0.0
    soc: float = 0.58             # 储能 SOC / 抽水蓄能上库水位 / 水电站水库库容 (0~1)
    inflow_kw: float = 0.0        # 水电站当前自然入库等效水能 (kW)
    spillage_kw: float = 0.0      # 水电站当前溢洪弃水等效功率 (kW)
    gt_prev_kw: float = 120.0
    cloud_shade: float = 0.0
    powered: bool = True
    island_id: int = 0

    # === 无功与电压物理状态 ===
    q_kvar: float = 0.0
    q_demand_kvar: float = 0.0
    voltage_pu: float = 1.000
    voltage_status: str = "OK"

    # === 机组角色与操作员控制参数 ===
    # unit_role: "baseload" (扛基荷) | "peaking" (调峰调频 AGC) | "manual" (手动定出力)
    unit_role: str = "peaking"
    manual_p: bool = False
    p_set_kw: float = 150.0
    q_set_kvar: float = 0.0
    tap_steps: int = 1
    oltc_tap: float = 1.00


@dataclass
class PowerLine:
    id: str
    u: str
    v: str
    capacity_kw: float = 420.0
    reactance: float = 0.10
    charging_kvar: float = 48.0
    elev_diff_m: float = 0.0
    capex_wan: int = 18
    upgraded: bool = False
    flow_kw: float = 0.0
    q_flow_kvar: float = 0.0
    loading_pct: float = 0.0
    overload_ticks: int = 0
    tripped: bool = False


@dataclass
class StormCloud:
    id: str
    x: float
    y: float
    vx: float
    vy: float
    radius: float
    density: float


class CityGridSandbox:
    """带 3D 地形 DEM、涨枯水期水库调节、机组角色分工与 P-f/Q-V 潮流的城市微电网沙盒。"""

    def __init__(self):
        self.map_size_id: str = "medium"
        self.cols: int = MAP_SIZES[self.map_size_id]["cols"]
        self.rows: int = MAP_SIZES[self.map_size_id]["rows"]
        self.terrain_preset: str = "canyon_hydro"
        self.terrain_seed: int = 42

        self.vertex_elev: List[List[float]] = []
        self.tiles: List[List[TileTerrain]] = []
        self.river_path: List[Tuple[int, int]] = []
        self.urban_candidates: List[Tuple[int, int]] = []

        self.nodes: Dict[str, GridNode] = {}
        self.lines: Dict[str, PowerLine] = {}
        self.clouds: List[StormCloud] = []

        # 仿真、季节、水期与运行方式状态
        self.step_idx: int = 0
        self.total_steps: int = 288
        self.season: str = "summer"
        self.hydro_regime: str = "auto"   # auto | wet | normal | dry
        self.effective_hydro_regime: str = "wet"
        self.op_mode: str = "normal"      # normal | max_mode | min_mode
        self.oni: float = 2.4
        self.controller_mode: str = "mpc"

        self.frequency_hz: float = 50.0
        self.h_eff_s: float = 3.6
        self.v_min_pu: float = 1.000
        self.v_max_pu: float = 1.000
        self.heat_boost_steps: int = 0
        self.wind_lull_steps: int = 0
        self.temperature_c: float = 28.0
        self.wind_speed_ms: float = 7.5
        self.solar_clear_factor: float = 0.0
        self.inflow_ratio_now: float = 1.0

        self.total_cost_yuan: float = 0.0
        self.total_shed_kwh: float = 0.0
        self.total_spillage_kwh: float = 0.0
        self.max_freq_dev_hz: float = 0.0
        self.trip_count: int = 0
        self.freq_history: List[dict] = []
        self.events_log: List[dict] = []
        self._line_seq = 1
        self._cloud_seq = 1

        self.generate_new_terrain(self.terrain_preset, self.terrain_seed, auto_populate=True)

    def _node_id(self, x: int, y: int) -> str:
        return f"n_{x}_{y}"

    def _log(self, level: str, msg: str) -> None:
        hour = (self.step_idx * 5) / 60.0
        hh = int(hour) % 24
        mm = int(round((hour - int(hour)) * 60)) % 60
        self.events_log.insert(0, {"time": f"{hh:02d}:{mm:02d}", "level": level, "msg": msg})
        if len(self.events_log) > 45:
            self.events_log.pop()

    def _site_eff_pct(self, tile: TileTerrain, btype: str) -> float:
        if btype == "wind":
            return round(min(260.0, (tile.wind_mult ** 2.4) * 100.0), 0)
        if btype == "pv":
            return round(tile.solar_mult * 100.0, 0)
        if btype in ("hydro", "pumped_hydro"):
            return round(tile.hydro_mult * 100.0, 0)
        return 100.0

    def _resolve_hydro_regime(self) -> str:
        """根据水期开关与当前季节决定实际生效的水文期 (wet / normal / dry)。"""
        if self.hydro_regime in ("wet", "normal", "dry"):
            return self.hydro_regime
        return SEASONS[self.season]["default_hydro_regime"]

    def _apply_recommended_roles(self, silent: bool = False) -> None:
        """
        符合现实电网自动调度：切换涨水期/枯水期时，自动为非人工锁定的机组推荐合理分工：
        - 涨水期 (wet)：水电扛基荷满发防弃水，燃机担调峰调频；
        - 枯水期 (dry)：燃机扛稳态基荷，水电切入「调峰调频 (低谷蓄水+尖峰快响)」！
        - 平水期 (normal)：水电与燃机均衡配合。
        操作员手动锁定的 manual 机组不会被系统越权覆盖！
        """
        eff = self._resolve_hydro_regime()
        self.effective_hydro_regime = eff
        for n in self.nodes.values():
            if n.unit_role == "manual" or n.manual_p:
                continue
            if n.btype == "hydro":
                n.unit_role = "baseload" if eff == "wet" else "peaking"
            elif n.btype == "gt":
                n.unit_role = "baseload" if eff == "dry" else "peaking"
            elif n.btype in ("pumped_hydro", "bess"):
                n.unit_role = "peaking"

        if not silent:
            if eff == "wet":
                self._log("NORMAL", "🌊 进入涨水期：自动分工 -> 水电【扛基荷满发防弃水】、燃机/抽蓄【担调峰调频】（可点击电厂随时手动调整）")
            elif eff == "dry":
                self._log("WARNING", "🏜 进入枯水期：来水稀缺！自动分工 -> 燃机【扛稳态基荷】、水电【转调峰调频：低谷蓄水、尖峰快响顶峰】")
            else:
                self._log("NORMAL", "⚖ 进入平水期：水电与燃机均衡协同调峰调频。")

    def generate_new_terrain(
        self,
        preset: Optional[str] = None,
        seed: Optional[int] = None,
        auto_populate: bool = True,
        map_size_id: Optional[str] = None,
        cols: Optional[int] = None,
        rows: Optional[int] = None,
    ) -> dict:
        if map_size_id and map_size_id in MAP_SIZES:
            self.map_size_id = map_size_id
            self.cols = MAP_SIZES[map_size_id]["cols"]
            self.rows = MAP_SIZES[map_size_id]["rows"]
        elif cols is not None and rows is not None:
            self.cols = int(np.clip(cols, 10, 26))
            self.rows = int(np.clip(rows, 8, 20))
            matched = next(
                (k for k, m in MAP_SIZES.items() if m["cols"] == self.cols and m["rows"] == self.rows),
                "custom",
            )
            self.map_size_id = matched

        if preset and preset in TERRAIN_PRESETS:
            self.terrain_preset = preset
        if seed is not None:
            self.terrain_seed = int(seed)

        (
            self.vertex_elev,
            self.tiles,
            self.river_path,
            self.urban_candidates,
        ) = generate_dem_terrain(
            cols=self.cols,
            rows=self.rows,
            preset=self.terrain_preset,
            seed=self.terrain_seed,
        )

        self.nodes = {}
        self.lines = {}
        self._line_seq = 1

        if auto_populate:
            self._populate_smart_default_city()
        else:
            self._place_only_urban_loads()

        self.reset_simulation_only()
        pname = TERRAIN_PRESETS[self.terrain_preset]["name"]
        area = round(self.cols * self.rows * TILE_AREA_KM2, 1)
        self._log("NORMAL", f"已生成地形「{pname}」({area} km², {self.cols}×{self.rows}, Seed #{self.terrain_seed})！")
        return self.get_state()

    def _place_only_urban_loads(self) -> None:
        chosen: List[Tuple[int, int]] = []
        for ux, uy in self.urban_candidates:
            if all(math.hypot(ux - cx, uy - cy) >= 2.0 for cx, cy in chosen):
                chosen.append((ux, uy))
            if len(chosen) == 4:
                break
        for ux, uy in self.urban_candidates:
            if len(chosen) == 4:
                break
            if (ux, uy) not in chosen:
                chosen.append((ux, uy))

        specs = [
            ("commercial", "CBD 商业中心"),
            ("hospital", "市第一医院"),
            ("residential", "东湖居民区"),
            ("residential", "南岸高密社区"),
        ]
        for (ux, uy), (bt, lbl) in zip(chosen, specs):
            nid = self._node_id(ux, uy)
            self.nodes[nid] = GridNode(id=nid, x=ux, y=uy, btype=bt, label=lbl)

    def _populate_smart_default_city(self) -> None:
        self._place_only_urban_loads()
        used = {(n.x, n.y) for n in self.nodes.values()}
        all_tiles = [t for row in self.tiles for t in row]

        # 1. 最大水头黄金坝址建调节水电站
        river_tiles = sorted([t for t in all_tiles if t.is_river and (t.x, t.y) not in used], key=lambda t: t.head_m, reverse=True)
        if river_tiles:
            best_hydro = river_tiles[0]
            nid = self._node_id(best_hydro.x, best_hydro.y)
            self.nodes[nid] = GridNode(
                id=nid, x=best_hydro.x, y=best_hydro.y, btype="hydro",
                label=f"峡谷水电 (ΔH={best_hydro.head_m:.0f}m)",
                capex_wan=round(180 * best_hydro.cost_mult),
                site_eff_pct=self._site_eff_pct(best_hydro, "hydro"),
                soc=0.65, p_set_kw=200.0, q_set_kvar=30.0,
            )
            used.add((best_hydro.x, best_hydro.y))

        # 2. 最强山脊风口建风电
        wind_cands = [t for t in all_tiles if not t.is_river and t.biome != "urban" and (t.x, t.y) not in used and t.x <= self.cols - 6]
        if wind_cands:
            best_wind = max(wind_cands, key=lambda t: t.wind_mult)
            nid = self._node_id(best_wind.x, best_wind.y)
            self.nodes[nid] = GridNode(
                id=nid, x=best_wind.x, y=best_wind.y, btype="wind",
                label=f"山脊风电 ({best_wind.elevation_m:.0f}m)",
                capex_wan=round(140 * best_wind.cost_mult),
                site_eff_pct=self._site_eff_pct(best_wind, "wind"),
            )
            used.add((best_wind.x, best_wind.y))

        # 3. 两处分散向阳坡建光伏
        pv_cands = sorted(
            [t for t in all_tiles if not t.is_river and t.biome != "urban" and t.slope_deg <= 20.0 and (t.x, t.y) not in used and t.x <= self.cols - 6],
            key=lambda t: t.solar_mult, reverse=True,
        )
        pv_chosen = []
        for t in pv_cands:
            if all(math.hypot(t.x - p.x, t.y - p.y) >= 3.2 for p in pv_chosen):
                pv_chosen.append(t)
            if len(pv_chosen) == 2:
                break
        for idx, t in enumerate(pv_chosen):
            nid = self._node_id(t.x, t.y)
            self.nodes[nid] = GridNode(
                id=nid, x=t.x, y=t.y, btype="pv", label=f"向阳光伏{idx + 1}期",
                capex_wan=round(110 * t.cost_mult),
                site_eff_pct=self._site_eff_pct(t, "pv"),
            )
            used.add((t.x, t.y))

        # 4. 燃气电厂
        flat_west = sorted(
            [t for t in all_tiles if not t.is_river and t.biome != "urban" and t.slope_deg <= 15.0 and (t.x, t.y) not in used and 1 <= t.x <= self.cols - 6],
            key=lambda t: abs(t.y - self.rows / 2) + abs(t.x - 3.5),
        )
        if flat_west:
            gt_t = flat_west[0]
            nid = self._node_id(gt_t.x, gt_t.y)
            self.nodes[nid] = GridNode(
                id=nid, x=gt_t.x, y=gt_t.y, btype="gt", label="1# 燃气电厂",
                capex_wan=round(240 * gt_t.cost_mult),
                gt_prev_kw=120.0, p_set_kw=180.0, q_set_kvar=40.0,
            )
            used.add((gt_t.x, gt_t.y))

        # 5. 枢纽储能 + 变电站 + 电容器 + 电抗器
        mid_zone = sorted(
            [t for t in all_tiles if not t.is_river and t.slope_deg <= 18.0 and (t.x, t.y) not in used and self.cols - 7 <= t.x <= self.cols - 3],
            key=lambda t: abs(t.x - (self.cols - 5)) + abs(t.y - self.rows * 0.5),
        )
        placed_hubs = []
        hub_specs = [
            ("bess", "枢纽储能站", 0),
            ("substation", "中心主变电站", 0),
            ("capacitor", "城东并联电容组", 1),
            ("reactor", "主网并联电抗器", 0),
        ]
        for bt, lbl, init_tap in hub_specs:
            pick = None
            for t in mid_zone:
                if (t.x, t.y) not in used and all(math.hypot(t.x - p.x, t.y - p.y) >= 1.5 for p in placed_hubs):
                    pick = t
                    break
            if not pick:
                continue
            nid = self._node_id(pick.x, pick.y)
            self.nodes[nid] = GridNode(
                id=nid, x=pick.x, y=pick.y, btype=bt, label=lbl,
                capex_wan=round(BUILDING_CATALOG[bt]["capex_wan"] * pick.cost_mult),
                tap_steps=init_tap,
            )
            used.add((pick.x, pick.y))
            placed_hubs.append(pick)

        # 6. 自动骨架连线 + 3 条联络环网
        node_list = list(self.nodes.values())
        if len(node_list) >= 2:
            connected = {node_list[0].id}
            remaining = {n.id for n in node_list[1:]}
            while remaining:
                best_pair, best_d = None, 1e9
                for u_id in connected:
                    nu = self.nodes[u_id]
                    for v_id in remaining:
                        nv = self.nodes[v_id]
                        d = math.hypot(nu.x - nv.x, nu.y - nv.y)
                        if d < best_d:
                            best_d, best_pair = d, (u_id, v_id)
                if not best_pair:
                    break
                self.add_line(best_pair[0], best_pair[1], silent=True, bypass_dist=True)
                connected.add(best_pair[1])
                remaining.remove(best_pair[1])

            pairs = []
            for i in range(len(node_list)):
                for j in range(i + 1, len(node_list)):
                    u, v = node_list[i], node_list[j]
                    exists = any((l.u == u.id and l.v == v.id) or (l.u == v.id and l.v == u.id) for l in self.lines.values())
                    if not exists:
                        d = math.hypot(u.x - v.x, u.y - v.y)
                        if d <= 4.6:
                            pairs.append((d, u.id, v.id))
            pairs.sort()
            for _, u_id, v_id in pairs[:3]:
                self.add_line(u_id, v_id, silent=True, bypass_dist=True)

        self._apply_recommended_roles(silent=True)

    def reset_simulation_only(self) -> dict:
        self.step_idx = 0
        self.frequency_hz = 50.0
        self.v_min_pu = 1.000
        self.v_max_pu = 1.000
        self.heat_boost_steps = 0
        self.wind_lull_steps = 0
        self.total_cost_yuan = 0.0
        self.total_shed_kwh = 0.0
        self.total_spillage_kwh = 0.0
        self.max_freq_dev_hz = 0.0
        self.trip_count = 0
        self.freq_history = []
        self.events_log = []
        self.clouds = [
            StormCloud(id="c_init_1", x=-1.5, y=2.2, vx=0.15, vy=0.05, radius=2.5, density=0.78),
        ]
        for n in self.nodes.values():
            n.soc = 0.62 if n.btype in ("hydro", "pumped_hydro") else 0.55
            n.inflow_kw = 0.0
            n.spillage_kw = 0.0
            n.gt_prev_kw = 120.0 if n.btype == "gt" else 0.0
            n.output_kw = 0.0
            n.q_kvar = 0.0
            n.voltage_pu = 1.000
            n.voltage_status = "OK"
            n.shed_kw = 0.0
            n.dr_kw = 0.0
            n.powered = True
            n.cloud_shade = 0.0
        for line in self.lines.values():
            line.flow_kw = 0.0
            line.q_flow_kvar = 0.0
            line.loading_pct = 0.0
            line.overload_ticks = 0
            line.tripped = False

        self._apply_recommended_roles(silent=True)
        self._evaluate_static_connectivity()
        self._log("NORMAL", "仿真时钟已重置至 00:00。")
        return self.get_state()

    def clear_power_assets(self) -> dict:
        keep = {nid: n for nid, n in self.nodes.items() if BUILDING_CATALOG[n.btype]["category"] == "load"}
        self.nodes = keep
        self.lines = {}
        self.reset_simulation_only()
        self._log("WARNING", "已清空全部电源与线路！请结合地形、四季与涨枯水期从零规划。")
        return self.get_state()

    def load_default_city(self) -> dict:
        return self.generate_new_terrain(self.terrain_preset, self.terrain_seed, auto_populate=True)

    def set_season_and_mode(
        self,
        season: Optional[str] = None,
        hydro_regime: Optional[str] = None,
        op_mode: Optional[str] = None,
        oni: Optional[float] = None,
        controller_mode: Optional[str] = None,
    ) -> dict:
        hydro_changed = False
        if season in SEASONS:
            self.season = season
            self._log("NORMAL", f"切换至 {SEASONS[season]['name']}：{SEASONS[season]['desc']}")
            if self.hydro_regime == "auto":
                hydro_changed = True
        if hydro_regime in HYDRO_REGIMES:
            self.hydro_regime = hydro_regime
            hydro_changed = True
        if hydro_changed:
            self._apply_recommended_roles(silent=False)
        if op_mode in OP_MODES:
            self.op_mode = op_mode
            lvl = "WARNING" if op_mode != "normal" else "NORMAL"
            self._log(lvl, f"切换运行方式 -> {OP_MODES[op_mode]['name']}：{OP_MODES[op_mode]['desc']}")
        if oni is not None:
            self.oni = max(0.0, min(3.5, float(oni)))
        if controller_mode in ("pid", "mpc"):
            self.controller_mode = controller_mode

        self._solve_current_snapshot(advance_clock=False)
        return self.get_state()

    def update_node_control(
        self,
        node_id: str,
        unit_role: Optional[str] = None,
        manual_p: Optional[bool] = None,
        p_set_kw: Optional[float] = None,
        q_set_kvar: Optional[float] = None,
        tap_steps: Optional[int] = None,
        oltc_tap: Optional[float] = None,
    ) -> dict:
        if node_id not in self.nodes:
            return {"ok": False, "error": "节点不存在"}
        n = self.nodes[node_id]
        meta = BUILDING_CATALOG[n.btype]

        if unit_role in ("baseload", "peaking", "manual"):
            n.unit_role = unit_role
            n.manual_p = (unit_role == "manual")
            role_cn = {"baseload": "🏭 扛基荷满发", "peaking": "⛰ 调峰调频 (AGC)", "manual": "🔒 手动定出力"}[unit_role]
            self._log("NORMAL", f"切换 {n.label} 运行角色 -> {role_cn}")
        if manual_p is not None:
            n.manual_p = bool(manual_p)
            if n.manual_p:
                n.unit_role = "manual"
            elif n.unit_role == "manual":
                n.unit_role = "peaking"
        if p_set_kw is not None:
            if n.btype in ("bess", "pumped_hydro"):
                n.p_set_kw = float(np.clip(p_set_kw, -meta["rated_kw"] * 1.4, meta["rated_kw"] * 1.4))
            else:
                n.p_set_kw = float(np.clip(p_set_kw, 0.0, meta.get("rated_kw", 320.0) * 1.9))
        if q_set_kvar is not None:
            q_lim = meta.get("q_max_kvar", 160.0)
            n.q_set_kvar = float(np.clip(q_set_kvar, -q_lim, q_lim))
        if tap_steps is not None and n.btype in ("capacitor", "reactor"):
            n.tap_steps = int(np.clip(tap_steps, 0, 3))
            q_val = n.tap_steps * meta["step_kvar"]
            self._log("NORMAL", f"⚡ 投切 {n.label} 至 {n.tap_steps} 档（无功出力 {q_val:+.0f} kvar）")
        if oltc_tap is not None and n.btype == "substation":
            n.oltc_tap = round(float(np.clip(oltc_tap, 0.95, 1.05)), 3)
            self._log("NORMAL", f"⚡ 调整 {n.label} OLTC 分接头 = {n.oltc_tap:.2f} p.u.")

        self._solve_current_snapshot(advance_clock=False)
        return {"ok": True, "state": self.get_state()}

    def place_building(self, x: int, y: int, btype: str) -> dict:
        if not (0 <= x < self.cols and 0 <= y < self.rows):
            return {"ok": False, "error": "坐标超出地图范围"}
        if btype not in BUILDING_CATALOG:
            return {"ok": False, "error": "未知建筑类型"}

        tile = self.tiles[y][x]
        meta = BUILDING_CATALOG[btype]

        if btype in ("hydro", "pumped_hydro") and not tile.is_river:
            return {"ok": False, "error": f"{meta['name']}只能建造在蓝色河道格上！"}
        if btype == "pumped_hydro" and tile.head_m < meta.get("min_head_m", 22.0):
            return {
                "ok": False,
                "error": f"此处河道水头落差仅 ΔH={tile.head_m:.1f}m，抽水蓄能要求高落差峡谷段（ΔH ≥ {meta['min_head_m']:.0f}m）！",
            }
        if btype not in ("hydro", "pumped_hydro") and tile.is_river:
            return {"ok": False, "error": "河道水域仅支持建造水电站或抽水蓄能电站！"}
        if tile.slope_deg > meta["max_slope"]:
            return {
                "ok": False,
                "error": f"此处坡度 {tile.slope_deg}° 过陡（{meta['name']}上限 {meta['max_slope']:.0f}°），请换平缓地块！",
            }

        nid = self._node_id(x, y)
        if nid in self.nodes:
            return {"ok": False, "error": "该地块已有建筑，请先拆除或选择空地"}

        eff = self._site_eff_pct(tile, btype)
        capex = round(meta["capex_wan"] * tile.cost_mult)
        extra_lbl = f"ΔH={tile.head_m:.0f}m" if btype in ("hydro", "pumped_hydro") else f"{tile.elevation_m:.0f}m"
        eff_reg = self._resolve_hydro_regime()
        default_role = "baseload" if (btype == "hydro" and eff_reg == "wet") or (btype == "gt" and eff_reg == "dry") else "peaking"

        node = GridNode(
            id=nid, x=x, y=y, btype=btype,
            label=f"{meta['name']}({extra_lbl})",
            capex_wan=capex, site_eff_pct=eff,
            soc=0.62,
            gt_prev_kw=100.0 if btype == "gt" else 0.0,
            unit_role=default_role,
            p_set_kw=150.0 if btype in ("gt", "hydro") else 0.0,
            tap_steps=2 if btype in ("capacitor", "reactor") else 0,
        )
        self.nodes[nid] = node
        self._evaluate_static_connectivity()
        self._log("NORMAL", f"新建 {meta['name']} 于海拔 {tile.elevation_m:.0f}m（造价 ¥{capex}万），请连线接入电网。")
        return {"ok": True, "state": self.get_state()}

    def remove_at(self, x: int, y: int) -> dict:
        nid = self._node_id(x, y)
        if nid not in self.nodes:
            return {"ok": False, "error": "该地块没有建筑"}
        node = self.nodes[nid]
        if BUILDING_CATALOG[node.btype]["category"] == "load" and len(
            [n for n in self.nodes.values() if BUILDING_CATALOG[n.btype]["category"] == "load"]
        ) <= 1:
            return {"ok": False, "error": "至少保留 1 座城市负荷中心"}

        del self.nodes[nid]
        to_del = [lid for lid, l in self.lines.items() if l.u == nid or l.v == nid]
        for lid in to_del:
            del self.lines[lid]
        self._evaluate_static_connectivity()
        self._solve_current_snapshot(advance_clock=False)
        self._log("WARNING", f"已拆除 {node.label} 及其相连的 {len(to_del)} 条输电线。")
        return {"ok": True, "state": self.get_state()}

    def add_line(self, u: str, v: str, silent: bool = False, bypass_dist: bool = False) -> dict:
        if u == v or u not in self.nodes or v not in self.nodes:
            return {"ok": False, "error": "必须连接两个不同的有效节点"}
        for l in self.lines.values():
            if (l.u == u and l.v == v) or (l.u == v and l.v == u):
                if not l.upgraded:
                    l.upgraded = True
                    l.capacity_kw = 720.0
                    l.reactance = round(l.reactance * 0.55, 4)
                    l.charging_kvar = round(l.charging_kvar * 1.6, 1)
                    l.capex_wan = round(l.capex_wan * 1.8)
                    l.tripped = False
                    l.overload_ticks = 0
                    if not silent:
                        self._log("NORMAL", f"线路 {l.id} 升级为双回加强线（720 kW）！")
                    self._solve_current_snapshot(advance_clock=False)
                    return {"ok": True, "upgraded": True, "state": self.get_state()}
                return {"ok": False, "error": "两节点间已是最高等级双回加强线"}

        nu, nv = self.nodes[u], self.nodes[v]
        dist = math.hypot(nu.x - nv.x, nu.y - nv.y)
        max_span = max(7.2, round(self.cols * 0.48, 1))
        if not bypass_dist and dist > max_span:
            return {"ok": False, "error": f"单跨输电线过长（>{max_span}格），请先建变电站中继！"}

        eu = self.tiles[nu.y][nu.x].elevation_m
        ev = self.tiles[nv.y][nv.x].elevation_m
        elev_diff = round(abs(eu - ev), 1)
        slope_penalty = 1.0 + (elev_diff / 220.0) * 0.55

        lid = f"L{self._line_seq}"
        self._line_seq += 1
        reactance = round((0.04 + 0.022 * dist) * slope_penalty, 4)
        charging = round(16.0 + 10.5 * dist, 1)
        capex = round((12 + 3.5 * dist) * slope_penalty)
        self.lines[lid] = PowerLine(
            id=lid, u=u, v=v, capacity_kw=420.0,
            reactance=reactance, charging_kvar=charging,
            elev_diff_m=elev_diff, capex_wan=capex,
        )
        self._evaluate_static_connectivity()
        if not silent:
            self._solve_current_snapshot(advance_clock=False)
            self._log("NORMAL", f"架设输电线 {lid}：{nu.label} ↔ {nv.label}（跨高差 {elev_diff:.0f}m）。")
        return {"ok": True, "state": self.get_state()}

    def remove_line(self, line_id: str) -> dict:
        if line_id not in self.lines:
            return {"ok": False, "error": "线路不存在"}
        del self.lines[line_id]
        self._evaluate_static_connectivity()
        self._solve_current_snapshot(advance_clock=False)
        self._log("WARNING", f"已拆除输电线 {line_id}。")
        return {"ok": True, "state": self.get_state()}

    def repair_or_upgrade_line(self, line_id: str, action: str = "repair") -> dict:
        if line_id not in self.lines:
            return {"ok": False, "error": "线路不存在"}
        l = self.lines[line_id]
        if action == "repair":
            l.tripped = False
            l.overload_ticks = 0
            self._evaluate_static_connectivity()
            self._log("NORMAL", f"⚡ 线路 {line_id} 已抢修合闸投运！")
        elif action == "upgrade":
            l.upgraded = True
            l.capacity_kw = 720.0
            l.reactance = round(l.reactance * 0.55, 4)
            l.charging_kvar = round(l.charging_kvar * 1.6, 1)
            l.capex_wan = round(l.capex_wan * 1.8)
            l.tripped = False
            l.overload_ticks = 0
            self._log("NORMAL", f"⚡ 线路 {line_id} 升级为双回加强线（720 kW）！")
        self._solve_current_snapshot(advance_clock=False)
        return {"ok": True, "state": self.get_state()}

    def trigger_disaster(self, kind: str) -> dict:
        if kind == "cloud":
            cid = f"c_{self._cloud_seq}"
            self._cloud_seq += 1
            self.clouds.append(StormCloud(id=cid, x=0.2, y=2.0 + (self._cloud_seq % 5) * 1.2, vx=0.22, vy=0.06, radius=2.9, density=0.84))
            self._log("WARNING", "⛈ 超级强对流积雨云生成！正翻越山脊向光伏电站飘移...")
        elif kind == "heat":
            self.heat_boost_steps = max(self.heat_boost_steps, 18)
            self._log("WARNING", "🔥 厄尔尼诺极端热浪爆发（+4.5℃）！空调有功与感性无功双双暴涨！")
        elif kind == "wind_lull":
            self.wind_lull_steps = max(self.wind_lull_steps, 18)
            self._log("WARNING", "🌫 大气静稳锁死！全城风速跌至静稳状态！")
        elif kind == "line_fault":
            active = [l for l in self.lines.values() if not l.tripped]
            if active:
                target = max(active, key=lambda l: l.loading_pct)
                target.tripped = True
                target.flow_kw = 0.0
                target.loading_pct = 0.0
                self.trip_count += 1
                self._evaluate_static_connectivity()
                self._solve_current_snapshot(advance_clock=False)
                self._log("CRITICAL", f"💥 雷击故障！重载线路 {target.id} 突发跳闸断开（N-1 冲击）！")
        return self.get_state()

    def _find_islands(self) -> List[List[str]]:
        adj: Dict[str, List[str]] = {nid: [] for nid in self.nodes}
        for l in self.lines.values():
            if not l.tripped and l.u in adj and l.v in adj:
                adj[l.u].append(l.v)
                adj[l.v].append(l.u)
        visited = set()
        islands = []
        for nid in self.nodes:
            if nid in visited:
                continue
            comp, queue = [], [nid]
            visited.add(nid)
            while queue:
                cur = queue.pop(0)
                comp.append(cur)
                for nb in adj[cur]:
                    if nb not in visited:
                        visited.add(nb)
                        queue.append(nb)
            islands.append(comp)
        return islands

    def _evaluate_static_connectivity(self) -> None:
        islands = self._find_islands()
        for idx, comp in enumerate(islands):
            has_source = any(BUILDING_CATALOG[self.nodes[nid].btype]["category"] in ("gen", "storage") for nid in comp)
            for nid in comp:
                self.nodes[nid].island_id = idx
                if BUILDING_CATALOG[self.nodes[nid].btype]["category"] == "load":
                    self.nodes[nid].powered = has_source

    def _update_weather_and_clouds(self, advance_clouds: bool = True) -> None:
        sea = SEASONS[self.season]
        hour = (self.step_idx * 5.0) / 60.0

        if sea["day_start"] <= hour <= sea["day_end"]:
            self.solar_clear_factor = max(
                0.0,
                math.sin(math.pi * (hour - sea["day_start"]) / (sea["day_end"] - sea["day_start"])) * sea["solar_mult"],
            )
        else:
            self.solar_clear_factor = 0.0

        oni_scale = 4.2 if self.season == "summer" else (2.4 if self.season in ("spring", "autumn") else 1.8)
        oni_bump = max(0.0, self.oni - 0.3) * oni_scale
        heat_extra = 4.5 if self.heat_boost_steps > 0 else 0.0
        self.temperature_c = round(
            sea["base_temp_c"] + oni_bump + sea["temp_swing_c"] * math.sin(math.pi * (hour - 8.5) / 12.0) + heat_extra,
            1,
        )

        base_wind = (7.6 + 1.8 * math.cos((hour - 3.0) * math.pi / 12.0)) * sea["wind_mult"]
        if self.season == "summer" and self.oni >= 1.8 and 17.5 <= hour <= 22.5:
            base_wind *= 0.40
        if self.wind_lull_steps > 0:
            base_wind = 1.2
        self.wind_speed_ms = round(max(0.6, base_wind), 1)

        # 涨水期 / 平水期 / 枯水期实时入库来水系数（叠加厄尔尼诺微扰动）
        eff = self._resolve_hydro_regime()
        self.effective_hydro_regime = eff
        base_inflow = HYDRO_REGIMES[eff]["inflow_ratio"]
        # 若为自动随四季联动，加入合理的自然来水随机起伏 (±8%) 与厄尔尼诺干旱折减
        natural_wave = 1.0 + 0.08 * math.sin(self.step_idx * 0.09 + self.terrain_seed)
        oni_drought = max(0.68, 1.0 - max(0.0, self.oni - 1.2) * 0.14) if eff != "wet" else max(0.88, 1.0 - max(0.0, self.oni - 2.0) * 0.08)
        self.inflow_ratio_now = round(base_inflow * natural_wave * oni_drought, 2)

        if advance_clouds:
            if self.oni >= 1.5 and self.step_idx in (132, 162, 190):
                cid = f"c_auto_{self._cloud_seq}"
                self._cloud_seq += 1
                self.clouds.append(StormCloud(id=cid, x=-1.2, y=1.8 + (self._cloud_seq % 5) * 1.3, vx=0.20, vy=0.05, radius=2.8, density=0.80))
                self._log("WARNING", "⛈ 强对流云团正翻越山地移入上空，局部光伏即将骤降！")

            alive = []
            for c in self.clouds:
                c.x += c.vx
                c.y += c.vy
                if -3.0 <= c.x <= self.cols + 3.5 and -3.0 <= c.y <= self.rows + 3.5:
                    alive.append(c)
            self.clouds = alive

            if self.heat_boost_steps > 0:
                self.heat_boost_steps -= 1
            if self.wind_lull_steps > 0:
                self.wind_lull_steps -= 1

    def _compute_decoupled_pf(self, comp: List[str], advance_clock: bool) -> None:
        n_count = len(comp)
        comp_set = set(comp)
        island_lines = [l for l in self.lines.values() if not l.tripped and l.u in comp_set and l.v in comp_set]

        if n_count <= 1 or not island_lines:
            for nid in comp:
                nd = self.nodes[nid]
                nd.voltage_pu = 1.000 if nd.powered else 0.0
                nd.voltage_status = "OK" if nd.powered else "LOW"
            for l in island_lines:
                l.flow_kw = 0.0
                l.q_flow_kvar = 0.0
                l.loading_pct = 0.0
            return

        idx_map = {nid: i for i, nid in enumerate(comp)}
        B = np.zeros((n_count, n_count), dtype=float)
        P_inj = np.zeros(n_count, dtype=float)
        Q_inj = np.zeros(n_count, dtype=float)

        slack_idx = 0
        for pref in ("gt", "hydro", "pumped_hydro", "bess"):
            found = [i for i, nid in enumerate(comp) if self.nodes[nid].btype == pref]
            if found:
                slack_idx = found[0]
                break

        for i, nid in enumerate(comp):
            nd = self.nodes[nid]
            P_inj[i] = nd.output_kw
            cat = BUILDING_CATALOG[nd.btype]["category"]
            if cat == "load":
                nd.q_kvar = round(-nd.q_demand_kvar, 1)
            elif nd.btype == "capacitor":
                nd.q_kvar = round(nd.tap_steps * BUILDING_CATALOG["capacitor"]["step_kvar"], 1)
            elif nd.btype == "reactor":
                nd.q_kvar = round(nd.tap_steps * BUILDING_CATALOG["reactor"]["step_kvar"], 1)
            elif nd.btype in ("gt", "hydro", "pumped_hydro", "bess"):
                nd.q_kvar = round(nd.q_set_kvar, 1)
            else:
                nd.q_kvar = 0.0
            Q_inj[i] = nd.q_kvar

        P_inj[slack_idx] -= float(np.sum(P_inj))

        for l in island_lines:
            iu = idx_map[l.u]
            iv = idx_map[l.v]
            b_val = 1.0 / max(0.015, l.reactance)
            B[iu, iu] += b_val
            B[iv, iv] += b_val
            B[iu, iv] -= b_val
            B[iv, iu] -= b_val

        keep_idx = [i for i in range(n_count) if i != slack_idx]
        theta = np.zeros(n_count, dtype=float)
        try:
            theta_red, *_ = np.linalg.lstsq(B[np.ix_(keep_idx, keep_idx)], P_inj[keep_idx], rcond=None)
            theta[keep_idx] = theta_red
        except Exception:
            pass

        for l in island_lines:
            iu = idx_map[l.u]
            iv = idx_map[l.v]
            flow = float((theta[iu] - theta[iv]) / max(0.015, l.reactance))
            l.flow_kw = round(flow, 1)
            l.loading_pct = round(abs(flow) / max(1.0, l.capacity_kw) * 100.0, 1)

            q_charge_half = 0.5 * l.charging_kvar
            q_series_loss = (abs(flow) / 420.0) ** 2 * l.reactance * 760.0
            Q_inj[iu] += q_charge_half - 0.5 * q_series_loss
            Q_inj[iv] += q_charge_half - 0.5 * q_series_loss

            if advance_clock:
                if l.loading_pct > 108.0:
                    l.overload_ticks += 1
                    if l.overload_ticks >= 5:
                        l.tripped = True
                        l.flow_kw = 0.0
                        l.loading_pct = 0.0
                        self.trip_count += 1
                        self._log("CRITICAL", f"🔥 线路 {l.id} 持续严重过载 (>108%) 触发过流跳闸！")
                else:
                    l.overload_ticks = max(0, l.overload_ticks - 1)

        slack_node = self.nodes[comp[slack_idx]]
        v_slack = 1.005 + (slack_node.q_set_kvar / 2600.0)
        if self.op_mode == "min_mode":
            v_slack += 0.020
        elif self.op_mode == "max_mode":
            v_slack -= 0.012

        s_q_base = 3800.0
        dv = np.zeros(n_count, dtype=float)
        B_q = B.copy()
        for i in range(n_count):
            B_q[i, i] += 0.35

        try:
            dv_red, *_ = np.linalg.lstsq(B_q[np.ix_(keep_idx, keep_idx)], Q_inj[keep_idx] / s_q_base, rcond=None)
            dv[keep_idx] = dv_red
        except Exception:
            pass

        oltc_bias = 0.0
        subs = [self.nodes[nid] for nid in comp if self.nodes[nid].btype == "substation"]
        if subs:
            oltc_bias = sum(s.oltc_tap - 1.0 for s in subs) / len(subs)

        for i, nid in enumerate(comp):
            nd = self.nodes[nid]
            if not nd.powered and BUILDING_CATALOG[nd.btype]["category"] == "load":
                nd.voltage_pu = 0.0
                nd.voltage_status = "LOW"
                continue
            v_val = v_slack + float(dv[i]) + (oltc_bias if BUILDING_CATALOG[nd.btype]["category"] == "load" else 0.0)
            v_val = float(np.clip(v_val, 0.82, 1.15))
            nd.voltage_pu = round(v_val, 3)
            nd.voltage_status = "LOW" if v_val < 0.950 else ("HIGH" if v_val > 1.050 else "OK")

        for l in island_lines:
            vu = self.nodes[l.u].voltage_pu
            vv = self.nodes[l.v].voltage_pu
            l.q_flow_kvar = round((vu - vv) / max(0.02, l.reactance) * 800.0, 1)

    def _solve_current_snapshot(self, advance_clock: bool = True) -> None:
        dt_h = 5.0 / 60.0
        self._update_weather_and_clouds(advance_clouds=advance_clock)
        hour = (self.step_idx * 5.0) / 60.0
        sea = SEASONS[self.season]

        if self.op_mode == "max_mode":
            mode_load_mult = 1.32
            eff_pf = max(0.78, sea["load_pf"] - 0.04)
        elif self.op_mode == "min_mode":
            mode_load_mult = 0.34
            eff_pf = min(0.97, sea["load_pf"] + 0.04)
        else:
            mode_load_mult = 1.00
            eff_pf = sea["load_pf"]

        tan_phi = math.tan(math.acos(eff_pf))

        # 1. 更新各节点最大可发容量、水库入库来水与负荷需求
        for node in self.nodes.values():
            tile = self.tiles[node.y][node.x]
            meta = BUILDING_CATALOG[node.btype]

            shade = 0.0
            for c in self.clouds:
                d = math.hypot(node.x + 0.5 - c.x, node.y + 0.5 - c.y)
                if d < c.radius:
                    shade = max(shade, c.density * (1.0 - (d / c.radius) ** 2))
            node.cloud_shade = round(min(0.92, shade), 3)

            if node.btype == "pv":
                local_temp = self.temperature_c - (tile.elevation_m / 100.0) * 0.65
                t_cell = local_temp + 26.0 * self.solar_clear_factor * (1.0 - node.cloud_shade)
                temp_derate = max(0.75, 1.0 - 0.0045 * max(0.0, t_cell - 25.0))
                node.avail_kw = round(
                    meta["rated_kw"] * self.solar_clear_factor * (1.0 - 0.90 * node.cloud_shade) * temp_derate * tile.solar_mult,
                    1,
                )
            elif node.btype == "wind":
                v_local = self.wind_speed_ms * tile.wind_mult
                if v_local < 3.0:
                    w_ratio = 0.0
                elif v_local >= 12.5:
                    w_ratio = 1.0
                else:
                    w_ratio = ((v_local - 3.0) / 9.5) ** 3
                cap_bonus = min(1.35, max(0.85, tile.wind_mult))
                node.avail_kw = round(meta["rated_kw"] * cap_bonus * w_ratio, 1)
            elif node.btype == "hydro":
                # 调节水电站：额定装机按水头落差 ΔH 放大，自然来水由涨/平/枯水期决定！
                rated_site = meta["rated_kw"] * tile.hydro_mult
                node.inflow_kw = round(rated_site * self.inflow_ratio_now, 1)
                res_cap = meta["reservoir_kwh"] * max(0.6, tile.hydro_mult)
                # 只要水库水位高于 10% 死水位，短时可发至额定装机顶峰；若见底，则只能发自然入库来水！
                max_by_water = node.inflow_kw + max(0.0, node.soc - 0.10) * res_cap / dt_h
                node.avail_kw = round(min(rated_site, max_by_water), 1)
            elif node.btype == "pumped_hydro":
                # 抽水蓄能：功率与水头相关，不受自然来水限制（靠上下水库循环抽放！）
                head_scale = min(1.35, max(0.85, tile.hydro_mult))
                node.avail_kw = round(meta["rated_kw"] * head_scale, 1)
            elif node.btype in ("gt", "bess"):
                node.avail_kw = meta["rated_kw"]
            elif meta["category"] == "load":
                base = meta["base_kw"] * sea["load_mult"]
                if self.op_mode == "max_mode":
                    diurnal = 1.15
                elif self.op_mode == "min_mode":
                    diurnal = 0.72
                else:
                    diurnal = (
                        0.72
                        + 0.25 * math.exp(-0.5 * ((hour - 13.0) / 3.2) ** 2)
                        + 0.36 * math.exp(-0.5 * ((hour - 19.8) / 2.6) ** 2)
                        - 0.16 * math.exp(-0.5 * ((hour - 4.0) / 2.2) ** 2)
                    )
                temp_hot = max(0.0, self.temperature_c - 27.5)
                temp_cold = max(0.0, 10.0 - self.temperature_c)
                ac_mult = 1.25 if node.btype == "residential" else (0.95 if node.btype == "commercial" else 0.35)
                thermal_kw = (6.8 * temp_hot + 0.45 * max(0.0, self.temperature_c - 34.0) ** 2 + 4.5 * temp_cold) * ac_mult
                p_dem = max(25.0, (base * diurnal + thermal_kw) * mode_load_mult)
                node.demand_kw = round(p_dem, 1)
                extra_q_ratio = 0.12 if (self.season == "summer" and self.temperature_c > 35.0) else 0.0
                node.q_demand_kvar = round(p_dem * (tan_phi + extra_q_ratio), 1)

        # 2. 按连通孤岛执行分层调度（基荷层 -> 快速水电/抽蓄/储能调频调峰层 -> 燃机跟进层）
        islands = self._find_islands()
        total_sys_imbalance = 0.0
        total_sys_shed = 0.0
        total_sys_spillage = 0.0
        total_sys_inertia_kw = 0.0
        fast_hydro_reg_active = 0.0  # 参与调峰调频的水电/抽蓄裕量，显著平抑 50Hz 频率毛刺！
        total_sys_bess_online = 0.0
        total_sys_cost_step = 0.0

        for l in self.lines.values():
            if l.tripped:
                l.flow_kw = 0.0
                l.q_flow_kvar = 0.0
                l.loading_pct = 0.0

        for idx, comp in enumerate(islands):
            nodes_in = [self.nodes[nid] for nid in comp]
            for n in nodes_in:
                n.island_id = idx
                n.output_kw = 0.0
                n.spillage_kw = 0.0
                n.shed_kw = 0.0
                n.dr_kw = 0.0

            loads = [n for n in nodes_in if BUILDING_CATALOG[n.btype]["category"] == "load"]
            pvs_winds = [n for n in nodes_in if n.btype in ("pv", "wind")]
            hydros = [n for n in nodes_in if n.btype == "hydro"]
            pumpeds = [n for n in nodes_in if n.btype == "pumped_hydro"]
            gts = [n for n in nodes_in if n.btype == "gt"]
            besses = [n for n in nodes_in if n.btype == "bess"]

            island_demand = sum(n.demand_kw for n in loads)
            gt_ramp = 38.0  # 燃气电厂慢爬坡 (38 kW / 5min)

            # A. 先结算风光自然出力 & 手动锁定机组 & 扛基荷 (baseload) 机组
            for n in pvs_winds:
                n.output_kw = n.avail_kw

            peaking_hydros = []
            peaking_gts = []
            peaking_storages = []  # 抽水蓄能 + 锂电储能

            # A1. 调节水电站按角色分配
            for n in hydros:
                if n.unit_role == "manual" or n.manual_p:
                    n.output_kw = round(float(np.clip(n.p_set_kw, 0.0, n.avail_kw)), 1)
                elif n.unit_role == "baseload":
                    # 扛基荷：尽量按满发/大发消纳来水（丰水期防弃水；若枯水期硬扛基荷很快会放干水库！）
                    target_base = n.avail_kw if self.effective_hydro_regime == "wet" else min(n.avail_kw, max(n.inflow_kw, n.avail_kw * 0.82))
                    n.output_kw = round(target_base, 1)
                else:
                    # peaking 调峰调频角色：稍后根据净负荷精准快速顶峰，低谷期自动压低蓄水！
                    peaking_hydros.append(n)

            # A2. 燃气电厂按角色分配
            for n in gts:
                lo = max(0.0, n.gt_prev_kw - gt_ramp) if advance_clock else 0.0
                hi = min(n.avail_kw, n.gt_prev_kw + gt_ramp) if advance_clock else n.avail_kw
                if n.unit_role == "manual" or n.manual_p:
                    n.output_kw = round(float(np.clip(n.p_set_kw, lo, hi)), 1)
                    if advance_clock:
                        n.gt_prev_kw = n.output_kw
                    total_sys_inertia_kw += n.output_kw
                    total_sys_cost_step += n.output_kw * dt_h * 0.68
                elif n.unit_role == "baseload":
                    # 枯水期扛稳态基荷：稳定在 72% 额定出力（最小运行方式下压至 35% 避免倒送过剩）
                    base_ratio = 0.35 if self.op_mode == "min_mode" else (0.85 if self.op_mode == "max_mode" else 0.72)
                    n.output_kw = round(float(np.clip(n.avail_kw * base_ratio, lo, hi)), 1)
                    if advance_clock:
                        n.gt_prev_kw = n.output_kw
                    total_sys_inertia_kw += n.output_kw
                    total_sys_cost_step += n.output_kw * dt_h * 0.68
                else:
                    peaking_gts.append(n)

            # A3. 抽水蓄能与储能手动锁定处理
            for n in pumpeds + besses:
                cap_kwh = BUILDING_CATALOG[n.btype]["capacity_kwh"]
                eta_c = 0.86 if n.btype == "pumped_hydro" else 0.94
                eta_d = 0.88 if n.btype == "pumped_hydro" else 0.94
                if n.unit_role == "manual" or n.manual_p:
                    max_d = min(n.avail_kw, max(0.0, n.soc - 0.10) * cap_kwh * eta_d / dt_h)
                    max_c = min(n.avail_kw, max(0.0, 0.95 - n.soc) * cap_kwh / (eta_c * dt_h))
                    p_i = float(np.clip(n.p_set_kw, -max_c, max_d))
                    n.output_kw = round(p_i, 1)
                    if advance_clock:
                        if p_i >= 0:
                            n.soc = round(max(0.10, n.soc - (p_i * dt_h) / (cap_kwh * eta_d)), 4)
                        else:
                            n.soc = round(min(0.95, n.soc + (-p_i * dt_h * eta_c) / cap_kwh), 4)
                    if n.btype == "pumped_hydro":
                        total_sys_inertia_kw += abs(p_i) * 0.8 + 80.0
                    elif n.soc > 0.12:
                        total_sys_bess_online += 1.0
                    total_sys_cost_step += abs(p_i) * dt_h * (0.10 if n.btype == "pumped_hydro" else 0.18)
                else:
                    peaking_storages.append(n)

            # B. 结算当前已确定的基荷 + 风光供给，算出剩余待调峰调频净缺口 net！
            fixed_supply = (
                sum(n.output_kw for n in pvs_winds)
                + sum(n.output_kw for n in hydros if n not in peaking_hydros)
                + sum(n.output_kw for n in gts if n not in peaking_gts)
                + sum(n.output_kw for n in pumpeds + besses if n not in peaking_storages)
            )
            net = island_demand - fixed_supply

            # B1. 优先由【调峰调频水电站 (peaking_hydros)】快速响应！
            # 枯水期低谷时 net<=0 或很小 -> 水电自动停机/低发把来水全攒进水库；高峰 net>0 -> 水电高速顶峰！
            if peaking_hydros:
                if net > 0.0:
                    total_h_avail = sum(n.avail_kw for n in peaking_hydros)
                    take_h = min(net, total_h_avail)
                    for n in peaking_hydros:
                        share = n.avail_kw / max(1e-6, total_h_avail)
                        n.output_kw = round(take_h * share, 1)
                        if n.soc > 0.14:
                            fast_hydro_reg_active += n.avail_kw
                    net -= take_h
                else:
                    # 负荷低谷/新能源过剩：调峰水电保持极低生态出力 (0 kW)，全力蓄水备战晚高峰！
                    for n in peaking_hydros:
                        n.output_kw = 0.0
                        if n.soc > 0.14:
                            fast_hydro_reg_active += n.avail_kw * 0.8

            # B2. 接着由【调峰燃机 (peaking_gts)】与【抽水蓄能 + 储能 (peaking_storages)】协同平衡剩余 net
            gt_min_sum = sum(max(0.0, n.gt_prev_kw - gt_ramp) for n in peaking_gts)
            gt_max_sum = sum(min(n.avail_kw, n.gt_prev_kw + gt_ramp) for n in peaking_gts)

            def _st_caps(st_node: GridNode) -> Tuple[float, float]:
                cap_kwh = BUILDING_CATALOG[st_node.btype]["capacity_kwh"]
                eta_c = 0.86 if st_node.btype == "pumped_hydro" else 0.94
                eta_d = 0.88 if st_node.btype == "pumped_hydro" else 0.94
                md = min(st_node.avail_kw, max(0.0, st_node.soc - 0.10) * cap_kwh * eta_d / dt_h)
                mc = min(st_node.avail_kw, max(0.0, 0.95 - st_node.soc) * cap_kwh / (eta_c * dt_h))
                return md, mc

            st_dis_sum = sum(_st_caps(n)[0] for n in peaking_storages)
            st_ch_sum = sum(_st_caps(n)[1] for n in peaking_storages)

            mpc_precharge = 0.0
            mpc_gt_floor = gt_min_sum
            if self.controller_mode == "mpc" and self.op_mode != "min_mode":
                if 10.0 <= hour <= 16.5 and peaking_storages:
                    avg_soc = sum(n.soc for n in peaking_storages) / len(peaking_storages)
                    if avg_soc < 0.86:
                        mpc_precharge = min(st_ch_sum * 0.6, 100.0 * len(peaking_storages))
                if 15.5 <= hour <= 20.5 and peaking_gts:
                    mpc_gt_floor = min(gt_max_sum, max(gt_min_sum, 0.62 * sum(n.avail_kw for n in peaking_gts)))

            if net <= 0.0:
                gt_disp = mpc_gt_floor if (self.controller_mode == "mpc" and self.op_mode != "min_mode") else gt_min_sum
                surplus = -net + gt_disp
                st_disp = -min(st_ch_sum, surplus)  # 负值：抽水蓄能抽水 / 储能充电！
                curtail = max(0.0, surplus + st_disp)
                dr_disp = 0.0
                # 富余绿电优先由风光弃电消化
                pv_w_sum = sum(n.output_kw for n in pvs_winds)
                if curtail > 0.1 and pv_w_sum > 0.1:
                    keep_ratio = max(0.0, (pv_w_sum - curtail) / pv_w_sum)
                    for n in pvs_winds:
                        n.output_kw = round(n.output_kw * keep_ratio, 1)
            else:
                if self.controller_mode == "mpc":
                    want_gt = max(mpc_gt_floor, net + mpc_precharge)
                    gt_disp = float(np.clip(want_gt, gt_min_sum, gt_max_sum))
                    rem = net - gt_disp
                    st_disp = min(st_dis_sum, rem) if rem > 0 else -min(st_ch_sum, -rem)
                else:
                    st_want = min(st_dis_sum, net * 0.55)
                    gt_disp = float(np.clip(net - st_want, gt_min_sum, gt_max_sum))
                    rem = net - gt_disp
                    st_disp = float(np.clip(rem, -st_ch_sum, st_dis_sum))
                shortfall = net - gt_disp - st_disp
                dr_avail = sum(n.demand_kw * (0.22 if n.btype == "residential" else 0.12) for n in loads if n.btype in ("residential", "commercial"))
                dr_disp = min(dr_avail, max(0.0, shortfall)) if shortfall > 5.0 else 0.0

            # 分摊到各 peaking_gts 和 peaking_storages
            for n in peaking_gts:
                lo = max(0.0, n.gt_prev_kw - gt_ramp)
                hi = min(n.avail_kw, n.gt_prev_kw + gt_ramp)
                share = (hi - lo) / max(1e-6, gt_max_sum - gt_min_sum) if gt_max_sum > gt_min_sum else 1.0 / len(peaking_gts)
                n.output_kw = round(lo + share * (gt_disp - gt_min_sum), 1)
                if advance_clock:
                    n.gt_prev_kw = n.output_kw
                total_sys_inertia_kw += n.output_kw
                total_sys_cost_step += n.output_kw * dt_h * 0.68

            for n in peaking_storages:
                md, mc = _st_caps(n)
                cap_kwh = BUILDING_CATALOG[n.btype]["capacity_kwh"]
                eta_c = 0.86 if n.btype == "pumped_hydro" else 0.94
                eta_d = 0.88 if n.btype == "pumped_hydro" else 0.94
                if st_disp >= 0:
                    p_i = st_disp * (md / max(1e-6, st_dis_sum)) if st_dis_sum > 1e-6 else 0.0
                    if advance_clock:
                        n.soc = round(max(0.10, n.soc - (p_i * dt_h) / (cap_kwh * eta_d)), 4)
                else:
                    p_i = st_disp * (mc / max(1e-6, st_ch_sum)) if st_ch_sum > 1e-6 else 0.0
                    if advance_clock:
                        n.soc = round(min(0.95, n.soc + (-p_i * dt_h * eta_c) / cap_kwh), 4)
                n.output_kw = round(p_i, 1)
                if n.btype == "pumped_hydro":
                    total_sys_inertia_kw += abs(p_i) * 0.8 + 90.0
                    if n.soc > 0.14:
                        fast_hydro_reg_active += n.avail_kw * 0.9
                elif n.soc > 0.12:
                    total_sys_bess_online += 1.0
                total_sys_cost_step += abs(p_i) * dt_h * (0.10 if n.btype == "pumped_hydro" else 0.18)

            # C. 更新所有调节水电站的水库库容与溢洪弃水！
            for n in hydros:
                tile = self.tiles[n.y][n.x]
                res_cap = BUILDING_CATALOG["hydro"]["reservoir_kwh"] * max(0.6, tile.hydro_mult)
                total_sys_inertia_kw += n.output_kw * 0.8 + 40.0
                if advance_clock:
                    delta_kwh = (n.inflow_kw - n.output_kw) * dt_h
                    new_kwh = n.soc * res_cap + delta_kwh
                    if new_kwh > res_cap:
                        spill_kwh = new_kwh - res_cap
                        n.spillage_kw = round(spill_kwh / dt_h, 1)
                        total_sys_spillage += spill_kwh
                        new_kwh = res_cap
                    else:
                        n.spillage_kw = 0.0
                    n.soc = round(float(np.clip(new_kwh / res_cap, 0.10, 1.00)), 4)
                else:
                    # 静态刷新时若满库且入流 > 出力也给出弃水提示
                    if n.soc >= 0.99 and n.inflow_kw > n.output_kw + 5.0:
                        n.spillage_kw = round(n.inflow_kw - n.output_kw, 1)

            # D. 核算负荷供应与停电
            total_supply = sum(n.output_kw for n in pvs_winds + hydros + gts + pumpeds + besses)
            rem_dr = dr_disp
            for n in loads:
                if n.btype in ("residential", "commercial") and rem_dr > 0.1:
                    cap_dr = n.demand_kw * (0.22 if n.btype == "residential" else 0.12)
                    take = min(cap_dr, rem_dr)
                    n.dr_kw = round(take, 1)
                    rem_dr -= take
                    total_sys_cost_step += take * dt_h * 1.15

            eff_demand = sum(n.demand_kw - n.dr_kw for n in loads)
            deficit = max(0.0, eff_demand - total_supply)
            total_sys_imbalance += (total_supply - eff_demand)

            rem_def = deficit
            for n in sorted(loads, key=lambda x: BUILDING_CATALOG[x.btype]["priority"]):
                need = n.demand_kw - n.dr_kw
                if rem_def > 0.5:
                    cut = min(need, rem_def)
                    n.shed_kw = round(cut, 1)
                    rem_def -= cut
                else:
                    n.shed_kw = 0.0
                n.served_kw = round(max(0.0, need - n.shed_kw), 1)
                n.output_kw = -n.served_kw
                n.powered = (n.shed_kw <= need * 0.25) and (n.served_kw > 1.0)
                if advance_clock and not n.powered and n.btype == "hospital":
                    self._log("CRITICAL", f"🚨 一级负荷「{n.label}」失电停电！请立即增援或抢修线路！")
                total_sys_shed += n.shed_kw
                total_sys_cost_step += n.shed_kw * dt_h * (28.0 if n.btype == "hospital" else 14.0)

            # E. 解耦潮流与电压分布
            self._compute_decoupled_pf(comp, advance_clock=advance_clock)

        # 3. 更新系统频率：水电/抽蓄承担调峰调频时，极快的一次调频增益能显著压平频率毛刺！
        s_base = 1000.0
        inertia_scale = 0.72 if self.op_mode == "min_mode" else (1.15 if self.op_mode == "max_mode" else 1.0)
        h_eff = (1.3 + min(3.2, total_sys_inertia_kw / 260.0) + min(1.1, total_sys_bess_online * 0.55)) * inertia_scale
        self.h_eff_s = round(h_eff, 2)

        # 水电快调频增益：有水电/抽蓄在 peaking 调频时，随机纹波衰减 45%！
        hydro_damp = 1.0 / (1.0 + min(1.2, fast_hydro_reg_active / 280.0))
        jitter = (math.sin(self.step_idx * 2.1) * 9.0 + math.cos(self.step_idx * 4.7) * 5.5) * hydro_damp
        df_target = ((total_sys_imbalance * (0.75 + 0.25 * hydro_damp) + jitter) / s_base) * 2.4 / max(1.1, h_eff * 0.55)
        self.frequency_hz = round(float(np.clip(50.0 + df_target, 48.8, 51.2)), 3)

        powered_vs = [n.voltage_pu for n in self.nodes.values() if n.voltage_pu > 0.5]
        self.v_min_pu = round(min(powered_vs), 3) if powered_vs else 0.0
        self.v_max_pu = round(max(powered_vs), 3) if powered_vs else 0.0

        if advance_clock:
            dev = abs(self.frequency_hz - 50.0)
            self.max_freq_dev_hz = round(max(self.max_freq_dev_hz, dev), 3)
            self.total_cost_yuan = round(self.total_cost_yuan + total_sys_cost_step, 1)
            self.total_shed_kwh = round(self.total_shed_kwh + total_sys_shed * dt_h, 1)
            self.total_spillage_kwh = round(self.total_spillage_kwh + total_sys_spillage, 1)

            hh = int(hour) % 24
            mm = int(round((hour - int(hour)) * 60)) % 60
            self.freq_history.append({
                "step": self.step_idx,
                "time": f"{hh:02d}:{mm:02d}",
                "freq": self.frequency_hz,
                "v_min": self.v_min_pu,
                "v_max": self.v_max_pu,
                "gen_kw": round(sum(max(0.0, n.output_kw) for n in self.nodes.values()), 1),
                "load_kw": round(sum(n.demand_kw for n in self.nodes.values() if BUILDING_CATALOG[n.btype]["category"] == "load"), 1),
                "shed_kw": round(total_sys_shed, 1),
            })
            if len(self.freq_history) > 288:
                self.freq_history.pop(0)

            self.step_idx += 1

    def advance(self, n_steps: int = 1) -> dict:
        n_steps = max(1, min(12, int(n_steps)))
        for _ in range(n_steps):
            if self.step_idx >= self.total_steps:
                break
            self._solve_current_snapshot(advance_clock=True)
        return self.get_state()

    def get_state(self) -> dict:
        hour = (self.step_idx * 5.0) / 60.0
        hh = int(hour) % 24
        mm = int(round((hour - int(hour)) * 60)) % 60
        total_capex = sum(n.capex_wan for n in self.nodes.values()) + sum(l.capex_wan for l in self.lines.values())
        loads = [n for n in self.nodes.values() if BUILDING_CATALOG[n.btype]["category"] == "load"]
        blackout_zones = sum(1 for n in loads if not n.powered)
        tripped_lines = sum(1 for l in self.lines.values() if l.tripped)
        overloaded_lines = sum(1 for l in self.lines.values() if (not l.tripped and l.loading_pct >= 85.0))
        low_v_nodes = sum(1 for n in self.nodes.values() if n.voltage_status == "LOW")
        high_v_nodes = sum(1 for n in self.nodes.values() if n.voltage_status == "HIGH")

        total_gen = sum(max(0.0, n.output_kw) for n in self.nodes.values())
        total_demand = sum(n.demand_kw for n in loads)
        total_shed_now = sum(n.shed_kw for n in loads)
        total_q_cap = sum(n.q_kvar for n in self.nodes.values() if n.btype == "capacitor")
        total_q_reac = sum(n.q_kvar for n in self.nodes.values() if n.btype == "reactor")
        spilling_now = sum(n.spillage_kw for n in self.nodes.values() if n.btype == "hydro")

        status = "NORMAL"
        if blackout_zones > 0 or tripped_lines > 0 or abs(self.frequency_hz - 50.0) >= 0.45:
            status = "CRITICAL"
        elif overloaded_lines > 0 or low_v_nodes > 0 or high_v_nodes > 0 or abs(self.frequency_hz - 50.0) >= 0.20:
            status = "WARNING"

        return {
            "cols": self.cols,
            "rows": self.rows,
            "map_size_id": self.map_size_id,
            "area_km2": round(self.cols * self.rows * TILE_AREA_KM2, 1),
            "map_sizes": list(MAP_SIZES.values()),
            "terrain_preset": self.terrain_preset,
            "terrain_seed": self.terrain_seed,
            "terrain_presets": list(TERRAIN_PRESETS.values()),
            "seasons": list(SEASONS.values()),
            "hydro_regimes": list(HYDRO_REGIMES.values()),
            "op_modes": list(OP_MODES.values()),
            "vertex_elev": self.vertex_elev,
            "tiles": [[t.to_dict() for t in row] for row in self.tiles],
            "river_path": self.river_path,
            "catalog": BUILDING_CATALOG,
            "nodes": [asdict(n) for n in self.nodes.values()],
            "lines": [asdict(l) for l in self.lines.values()],
            "clouds": [asdict(c) for c in self.clouds],
            "sim": {
                "step": self.step_idx,
                "total_steps": self.total_steps,
                "time_str": f"{hh:02d}:{mm:02d}",
                "done": self.step_idx >= self.total_steps,
                "season": self.season,
                "hydro_regime": self.hydro_regime,
                "effective_hydro_regime": self.effective_hydro_regime,
                "op_mode": self.op_mode,
                "oni": self.oni,
                "controller_mode": self.controller_mode,
                "frequency_hz": self.frequency_hz,
                "h_eff_s": self.h_eff_s,
                "v_min_pu": self.v_min_pu,
                "v_max_pu": self.v_max_pu,
                "low_v_nodes": low_v_nodes,
                "high_v_nodes": high_v_nodes,
                "total_q_cap_kvar": round(total_q_cap, 1),
                "total_q_reac_kvar": round(total_q_reac, 1),
                "temperature_c": self.temperature_c,
                "wind_speed_ms": self.wind_speed_ms,
                "solar_factor": round(self.solar_clear_factor, 2),
                "drought_factor": self.inflow_ratio_now,
                "spilling_now_kw": round(spilling_now, 1),
                "total_spillage_kwh": self.total_spillage_kwh,
                "heat_boost_steps": self.heat_boost_steps,
                "wind_lull_steps": self.wind_lull_steps,
                "status": status,
                "total_gen_kw": round(total_gen, 1),
                "total_demand_kw": round(total_demand, 1),
                "total_shed_now_kw": round(total_shed_now, 1),
                "total_capex_wan": total_capex,
                "total_cost_yuan": self.total_cost_yuan,
                "total_shed_kwh": self.total_shed_kwh,
                "max_freq_dev_hz": self.max_freq_dev_hz,
                "blackout_zones": blackout_zones,
                "tripped_lines": tripped_lines,
                "overloaded_lines": overloaded_lines,
            },
            "freq_history": self.freq_history[-96:],
            "events_log": self.events_log[:25],
        }

    # ==================== 布局蓝图导出 / 导入与本地文件存档 (saves/*.json) ====================

    def export_blueprint(self, name: str = "未命名布局") -> dict:
        """导出纯布局蓝图 JSON（地形+面积+建筑+线路+机组工种+无功档位，读档重置到 00:00）。"""
        total_capex = sum(n.capex_wan for n in self.nodes.values()) + sum(l.capex_wan for l in self.lines.values())
        return {
            "schema": "gridcity_blueprint_v1",
            "name": name.strip() or "未命名布局",
            "saved_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "map_size_id": self.map_size_id,
            "cols": self.cols,
            "rows": self.rows,
            "area_km2": round(self.cols * self.rows * TILE_AREA_KM2, 1),
            "terrain_preset": self.terrain_preset,
            "terrain_name": TERRAIN_PRESETS.get(self.terrain_preset, {}).get("name", self.terrain_preset),
            "terrain_seed": self.terrain_seed,
            "total_capex_wan": total_capex,
            "env": {
                "season": self.season,
                "hydro_regime": self.hydro_regime,
                "op_mode": self.op_mode,
                "oni": self.oni,
                "controller_mode": self.controller_mode,
            },
            "nodes": [
                {
                    "x": n.x,
                    "y": n.y,
                    "btype": n.btype,
                    "label": n.label,
                    "capex_wan": n.capex_wan,
                    "unit_role": n.unit_role,
                    "manual_p": n.manual_p,
                    "p_set_kw": n.p_set_kw,
                    "q_set_kvar": n.q_set_kvar,
                    "tap_steps": n.tap_steps,
                    "oltc_tap": n.oltc_tap,
                }
                for n in self.nodes.values()
            ],
            "lines": [
                {
                    "u": l.u,
                    "v": l.v,
                    "upgraded": l.upgraded,
                }
                for l in self.lines.values()
            ],
        }

    def load_blueprint_dict(self, bp: dict) -> dict:
        """从蓝图字典完整还原 3D 地形、地图面积、建筑节点、输电线路及参数，并重置时钟到 00:00。"""
        if not isinstance(bp, dict) or "nodes" not in bp:
            return {"ok": False, "error": "蓝图 JSON 格式无效（缺少 nodes 字段）"}

        cols = int(bp.get("cols", 18))
        rows = int(bp.get("rows", 13))
        preset = bp.get("terrain_preset", "canyon_hydro")
        seed = int(bp.get("terrain_seed", 42))

        # 1. 重建完全一致的 3D 地形与面积
        self.generate_new_terrain(
            preset=preset,
            seed=seed,
            auto_populate=False,
            cols=cols,
            rows=rows,
        )

        # 2. 还原全部建筑节点
        self.nodes = {}
        self.lines = {}
        self._line_seq = 1
        for nd in bp.get("nodes", []):
            x, y = int(nd["x"]), int(nd["y"])
            btype = nd.get("btype")
            if not (0 <= x < self.cols and 0 <= y < self.rows) or btype not in BUILDING_CATALOG:
                continue
            tile = self.tiles[y][x]
            nid = self._node_id(x, y)
            self.nodes[nid] = GridNode(
                id=nid,
                x=x,
                y=y,
                btype=btype,
                label=nd.get("label", BUILDING_CATALOG[btype]["name"]),
                capex_wan=int(nd.get("capex_wan", round(BUILDING_CATALOG[btype]["capex_wan"] * tile.cost_mult))),
                site_eff_pct=self._site_eff_pct(tile, btype),
                unit_role=nd.get("unit_role", "peaking"),
                manual_p=bool(nd.get("manual_p", False)),
                p_set_kw=float(nd.get("p_set_kw", 150.0)),
                q_set_kvar=float(nd.get("q_set_kvar", 0.0)),
                tap_steps=int(nd.get("tap_steps", 0)),
                oltc_tap=float(nd.get("oltc_tap", 1.0)),
            )

        # 3. 还原全部输电线路及双回加强状态
        for ld in bp.get("lines", []):
            u, v = ld.get("u"), ld.get("v")
            if u in self.nodes and v in self.nodes:
                res = self.add_line(u, v, silent=True, bypass_dist=True)
                if res.get("ok") and ld.get("upgraded"):
                    self.add_line(u, v, silent=True, bypass_dist=True)

        # 4. 还原环境配置并重置时钟至 00:00
        env = bp.get("env", {})
        if env.get("season") in SEASONS:
            self.season = env["season"]
        if env.get("hydro_regime") in HYDRO_REGIMES:
            self.hydro_regime = env["hydro_regime"]
        if env.get("op_mode") in OP_MODES:
            self.op_mode = env["op_mode"]
        if "oni" in env:
            self.oni = max(0.0, min(3.5, float(env["oni"])))
        if env.get("controller_mode") in ("pid", "mpc"):
            self.controller_mode = env["controller_mode"]

        # 注意：不覆盖蓝图里保存的机组工种角色，仅重置时间与动态状态！
        self.step_idx = 0
        self.frequency_hz = 50.0
        self.total_cost_yuan = 0.0
        self.total_shed_kwh = 0.0
        self.total_spillage_kwh = 0.0
        self.max_freq_dev_hz = 0.0
        self.trip_count = 0
        self.freq_history = []
        self.events_log = []
        self.clouds = [StormCloud(id="c_init_1", x=-1.5, y=2.2, vx=0.15, vy=0.05, radius=2.5, density=0.78)]
        for n in self.nodes.values():
            n.soc = 0.62 if n.btype in ("hydro", "pumped_hydro") else 0.55
            n.gt_prev_kw = 120.0 if n.btype == "gt" else 0.0
        self._evaluate_static_connectivity()
        self._solve_current_snapshot(advance_clock=False)

        bp_name = bp.get("name", "导入布局")
        area = round(self.cols * self.rows * TILE_AREA_KM2, 1)
        self._log("NORMAL", f"📂 已载入蓝图「{bp_name}」({area} km², {self.cols}×{self.rows})，时钟重置为 00:00！")
        return {"ok": True, "state": self.get_state()}

    @staticmethod
    def _ensure_saves_dir() -> Path:
        SAVES_DIR.mkdir(parents=True, exist_ok=True)
        return SAVES_DIR

    @staticmethod
    def _safe_save_path(save_id: str) -> Optional[Path]:
        if not re.fullmatch(r"[A-Za-z0-9_\-]+", save_id):
            return None
        return SAVES_DIR / f"{save_id}.json"

    def list_saves(self) -> List[dict]:
        """列出本地 saves/ 目录下所有已保存的蓝图摘要（按最新保存排序）。"""
        d = self._ensure_saves_dir()
        items = []
        for p in sorted(d.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                items.append({
                    "id": p.stem,
                    "name": data.get("name", p.stem),
                    "saved_at": data.get("saved_at", ""),
                    "terrain_preset": data.get("terrain_preset", "canyon_hydro"),
                    "terrain_name": data.get("terrain_name", TERRAIN_PRESETS.get(data.get("terrain_preset", ""), {}).get("name", "地形")),
                    "cols": data.get("cols", 14),
                    "rows": data.get("rows", 10),
                    "area_km2": data.get("area_km2", round(data.get("cols", 14) * data.get("rows", 10) * TILE_AREA_KM2, 1)),
                    "total_capex_wan": data.get("total_capex_wan", 0),
                })
            except Exception:
                continue
        return items

    def save_to_disk(self, name: str) -> dict:
        d = self._ensure_saves_dir()
        bp = self.export_blueprint(name=name)
        save_id = f"bp_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:5]}"
        bp["id"] = save_id
        (d / f"{save_id}.json").write_text(json.dumps(bp, ensure_ascii=False, indent=2), encoding="utf-8")
        self._log("NORMAL", f"💾 已保存布局蓝图「{bp['name']}」至本地 saves/{save_id}.json")
        return {"ok": True, "id": save_id, "saves": self.list_saves()}

    def load_from_disk(self, save_id: str) -> dict:
        p = self._safe_save_path(save_id)
        if not p or not p.exists():
            return {"ok": False, "error": "存档文件不存在"}
        bp = json.loads(p.read_text(encoding="utf-8"))
        return self.load_blueprint_dict(bp)

    def get_save_blueprint(self, save_id: str) -> Optional[dict]:
        p = self._safe_save_path(save_id)
        if not p or not p.exists():
            return None
        return json.loads(p.read_text(encoding="utf-8"))

    def delete_save(self, save_id: str) -> dict:
        p = self._safe_save_path(save_id)
        if not p or not p.exists():
            return {"ok": False, "error": "存档文件不存在"}
        p.unlink()
        return {"ok": True, "saves": self.list_saves()}

    def import_blueprint_and_save(self, bp: dict, save_to_disk: bool = True) -> dict:
        res = self.load_blueprint_dict(bp)
        if not res.get("ok"):
            return res
        if save_to_disk:
            self.save_to_disk(bp.get("name", "导入的布局蓝图"))
        return {"ok": True, "state": res["state"], "saves": self.list_saves()}
