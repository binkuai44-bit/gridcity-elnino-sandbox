"""
厄尔尼诺 (El Niño) 极端天气剧本与气象-源荷生成引擎。

本模块负责生成 24 小时（288 步，每步 5 分钟）的：
- 环境温度 (℃) 与 厄尔尼诺升温异常 (ONI 强度映射)
- 太阳辐照度 (W/m²) 与 强对流云层遮挡因子
- 风速 (m/s)
- 光伏理论最大可发功率 (kW，计入高温效率衰减)
- 风电理论最大可发功率 (kW，计入切入/额定/切出风速曲线)
- 原始电力负荷需求 (kW，计入高温导致空调负荷非线性暴涨)

同时支持运行过程中由用户手动注入“突发极端事件”！
"""

from dataclasses import dataclass
from typing import Dict, List, Optional
import numpy as np

from .config import GridConfig


SCENARIOS: Dict[str, dict] = {
    "el_nino_composite": {
        "id": "el_nino_composite",
        "name": "强厄尔尼诺综合风暴（推荐）",
        "oni": 2.4,
        "badge": "极端 · 地狱难度",
        "description": (
            "模拟超强厄尔尼诺年典型夏季日：午后 41℃ 持续高温拉爆空调负荷，"
            "13:30 突发强对流乌云导致光伏 5 分钟内暴跌 72%，傍晚转入静稳无风酷热夜，"
            "全面考验惯量支撑、储能预留与前瞻调度能力。"
        ),
        "events": [
            {"hour": 11.5, "label": "41℃ 极端热浪来袭"},
            {"hour": 13.5, "label": "强对流乌云光伏骤降 -72%"},
            {"hour": 18.5, "label": "静稳无风晚高峰冲击"},
        ],
    },
    "heatwave_peak": {
        "id": "heatwave_peak",
        "name": "42℃ 持续极端热浪",
        "oni": 2.6,
        "badge": "高温 · 高负荷",
        "description": (
            "副热带高压异常偏强，连续 42℃ 酷暑导致光伏组件高温效率衰减，"
            "同时制冷空调负荷全天居高不下，极易在傍晚光伏退坡时触发供应缺口。"
        ),
        "events": [
            {"hour": 10.0, "label": "高温突破 38℃"},
            {"hour": 14.5, "label": "42℃ 空调负荷尖峰"},
            {"hour": 19.0, "label": "日落后高热负荷持续"},
        ],
    },
    "cloud_storm": {
        "id": "cloud_storm",
        "name": "强对流乌云连续突袭",
        "oni": 1.9,
        "badge": "骤变 · 调频考验",
        "description": (
            "厄尔尼诺诱发的局地强对流天气：午间多次突发厚积云遮挡，光伏出力在几分钟内"
            "剧烈震荡 60%~75%，直接冲击低惯量微电网的 50Hz 系统频率。"
        ),
        "events": [
            {"hour": 10.5, "label": "第一波乌云骤降 -65%"},
            {"hour": 13.0, "label": "超级单体遮挡 -78%"},
            {"hour": 15.5, "label": "阵风+云团剧烈波动"},
        ],
    },
    "stagnant_night": {
        "id": "stagnant_night",
        "name": "静稳无风酷热夜",
        "oni": 2.1,
        "badge": "缺风 · 续航考验",
        "description": (
            "白天气象晴朗、光伏出力过剩；但傍晚起进入大气静稳状态，风速几乎归零，"
            "闷热夜晚空调负荷居高不下。若白天未科学蓄电或提前放空储能，夜间必然限电。"
        ),
        "events": [
            {"hour": 12.0, "label": "午间光伏大发（蓄电窗口）"},
            {"hour": 17.5, "label": "风速骤降至静稳"},
            {"hour": 20.0, "label": "无风光酷热夜高峰"},
        ],
    },
    "normal_day": {
        "id": "normal_day",
        "name": "基准温和气候日（对照组）",
        "oni": 0.2,
        "badge": "温和 · 对照组",
        "description": (
            "无厄尔尼诺异常的标准夏日：最高气温 30℃，风速平稳、光照柔和，"
            "用于对比极端气候下电网频率与调度成本的剧烈变化。"
        ),
        "events": [
            {"hour": 12.5, "label": "光伏正午平缓达峰"},
            {"hour": 19.5, "label": "常规晚间居民高峰"},
        ],
    },
}


@dataclass
class WeatherStep:
    step: int
    hour: float
    temperature_c: float
    irradiance_wm2: float
    cloud_cover: float        # 0.0 (万里无云) ~ 1.0 (完全遮挡)
    wind_speed_ms: float
    pv_avail_kw: float
    wind_avail_kw: float
    base_load_kw: float       # 原始总用电负荷（含高温空调负荷）
    tou_price: float          # 分时参考电价（元/kWh）
    event_tag: str = ""       # 当前时刻极端天气播报标签


def _wind_power_kw(wind_speed: np.ndarray, rated_kw: float) -> np.ndarray:
    """标准风力机功率特性曲线：切入 3m/s，额定 12m/s，切出 25m/s。"""
    v_in, v_rated, v_out = 3.0, 12.0, 25.0
    p = np.zeros_like(wind_speed, dtype=float)
    mask_cubic = (wind_speed >= v_in) & (wind_speed < v_rated)
    mask_rated = (wind_speed >= v_rated) & (wind_speed <= v_out)
    p[mask_cubic] = rated_kw * ((wind_speed[mask_cubic] - v_in) / (v_rated - v_in)) ** 3
    p[mask_rated] = rated_kw
    return p


def _tou_price_curve(hours: np.ndarray) -> np.ndarray:
    """典型工商业/微电网分时电价 (元/kWh)：谷段 / 平段 / 峰段 / 尖峰。"""
    prices = np.full_like(hours, 0.72, dtype=float)
    # 谷段 00:00-07:00, 23:00-24:00
    prices[(hours < 7.0) | (hours >= 23.0)] = 0.36
    # 午间峰段 11:00-15:00
    prices[(hours >= 11.0) & (hours < 15.0)] = 1.08
    # 晚间尖峰 18:00-22:00
    prices[(hours >= 18.0) & (hours < 22.0)] = 1.38
    return prices


def generate_scenario_profile(
    scenario_id: str,
    config: GridConfig,
    el_nino_intensity: Optional[float] = None,
    seed: int = 42,
) -> List[WeatherStep]:
    """
    根据剧本名称与厄尔尼诺 ONI 强度，生成全天 288 步确定性+微扰动的气象与负荷曲线。
    """
    if scenario_id not in SCENARIOS:
        scenario_id = "el_nino_composite"

    meta = SCENARIOS[scenario_id]
    oni = float(meta["oni"] if el_nino_intensity is None else el_nino_intensity)
    oni = float(np.clip(oni, 0.0, 3.5))

    rng = np.random.default_rng(seed)
    n = config.total_steps
    steps = np.arange(n)
    hours = steps * (config.dt_minutes / 60.0)

    # 1. 基础晴空太阳辐照度 (W/m²)：日出 5:45，正午 12:30 达峰 ~980 W/m²，日落 19:15
    clear_sky_irr = np.maximum(0.0, 980.0 * np.sin(np.pi * (hours - 5.75) / 13.5))
    clear_sky_irr[(hours < 5.75) | (hours > 19.25)] = 0.0

    # 2. 基础气温曲线 (℃)：随厄尔尼诺 ONI 指数抬升
    # ONI = 0.2 -> 日均 26℃, 最高 30.5℃; ONI = 2.4 -> 最高可达 41℃+
    temp_offset = max(0.0, oni - 0.3) * 4.4
    temp = (
        25.0
        + temp_offset
        + 5.2 * np.sin(np.pi * (hours - 8.5) / 12.0)
        + rng.normal(0.0, 0.18, n)
    )

    # 3. 基础云层与风速
    cloud = np.clip(0.08 + 0.05 * np.sin(hours * 0.7) + rng.normal(0.0, 0.02, n), 0.0, 0.95)
    wind = np.clip(
        7.8
        + 1.6 * np.cos((hours - 3.0) * np.pi / 12.0)
        + 0.7 * np.sin(hours * 1.1)
        + rng.normal(0.0, 0.35, n),
        0.5,
        22.0,
    )

    event_tags = [""] * n

    # 4. 剧本专属极端天气注入
    if scenario_id == "el_nino_composite":
        # 午后热浪再抬升 +2.2℃
        heat_bump = 2.4 * np.exp(-0.5 * ((hours - 15.0) / 3.2) ** 2)
        temp += heat_bump
        # 13:20 - 14:40 突发强对流超级单体乌云，光伏陡降 72%
        storm_mask = (hours >= 13.35) & (hours <= 14.65)
        cloud[storm_mask] = np.clip(
            0.76 + 0.10 * np.sin((hours[storm_mask] - 13.35) * 9.0), 0.65, 0.88
        )
        # 14:40 - 15:30 乌云快速散开，形成光伏反冲
        # 17:30 后风速骤降进入静稳酷热夜
        wind_decay = 1.0 / (1.0 + np.exp((hours - 17.5) * 2.2))
        wind = wind * (0.28 + 0.72 * wind_decay) + 0.9
        # 标注关键事件播报
        for i, h in enumerate(hours):
            if 11.5 <= h < 13.35:
                event_tags[i] = "高温橙色预警：空调负荷持续攀升"
            elif 13.35 <= h <= 14.65:
                event_tags[i] = "极端冲击：强对流乌云遮挡，光伏暴跌 -72%！"
            elif 17.5 <= h <= 22.0:
                event_tags[i] = "静稳酷热晚高峰：风电骤减 + 空调满载"

    elif scenario_id == "heatwave_peak":
        heat_bump = 3.6 * np.exp(-0.5 * ((hours - 14.8) / 4.0) ** 2)
        temp += heat_bump
        # 夜晚降温慢，持续闷热
        temp[hours >= 18.0] += 2.2
        cloud = np.clip(cloud * 0.6, 0.02, 0.25)
        wind = np.clip(wind * 0.72, 1.5, 11.0)
        for i, h in enumerate(hours):
            if 10.5 <= h < 17.5:
                event_tags[i] = "42℃ 极端热浪：光伏高温衰减 + 制冷负荷激增"
            elif 17.5 <= h <= 22.5:
                event_tags[i] = "日落后余热未退：高空调负荷冲击晚高峰"

    elif scenario_id == "cloud_storm":
        # 三轮连续强对流骤变云团
        waves = [
            (10.3, 11.0, 0.72, "第一波强对流云团突袭（光伏 -68%）"),
            (12.8, 13.8, 0.82, "超级积雨云过境（光伏 -78%）"),
            (15.2, 16.0, 0.70, "午后阵性云团剧烈震荡"),
        ]
        for h_start, h_end, depth, msg in waves:
            mask = (hours >= h_start) & (hours <= h_end)
            cloud[mask] = np.clip(depth + rng.normal(0.0, 0.04, np.sum(mask)), 0.55, 0.90)
            for idx in np.where(mask)[0]:
                event_tags[idx] = msg
        # 伴随阵风扰动
        gust_mask = (hours >= 12.5) & (hours <= 16.2)
        wind[gust_mask] += 3.2 * np.sin((hours[gust_mask] - 12.5) * 6.0)
        wind = np.clip(wind, 1.0, 23.0)

    elif scenario_id == "stagnant_night":
        cloud = np.clip(cloud * 0.45, 0.02, 0.18)
        # 16:30 以后风速几乎完全归零（大气静稳）
        wind_decay = 1.0 / (1.0 + np.exp((hours - 16.8) * 3.0))
        wind = wind * (0.12 + 0.88 * wind_decay) + 0.6
        temp[hours >= 17.0] += 3.0
        for i, h in enumerate(hours):
            if 10.5 <= h <= 15.0:
                event_tags[i] = "午间晴空大发：建议提前为储能充满电"
            elif 17.0 <= h <= 23.0:
                event_tags[i] = "静稳无风酷热夜：风光出力归零，全靠蓄电与燃机顶峰"

    else:  # normal_day
        for i, h in enumerate(hours):
            if 11.5 <= h <= 14.0:
                event_tags[i] = "气候温和：光伏平稳达峰"
            elif 18.5 <= h <= 21.0:
                event_tags[i] = "常规晚高峰：供需相对充裕"

    # 5. 计算光伏出力（含云层遮挡 + 高温效率衰减）
    eff_irr = clear_sky_irr * (1.0 - 0.92 * cloud)
    # 组件温度近似 T_cell = T_amb + 0.028 * Irradiance
    t_cell = temp + 0.028 * eff_irr
    temp_derating = 1.0 - config.pv_temp_coeff * np.maximum(0.0, t_cell - 25.0)
    temp_derating = np.clip(temp_derating, 0.72, 1.02)
    pv_avail = config.pv_rated_kw * (eff_irr / 1000.0) * temp_derating
    pv_avail = np.clip(pv_avail, 0.0, config.pv_rated_kw)

    # 6. 计算风电出力
    wind_avail = _wind_power_kw(wind, config.wind_rated_kw)

    # 7. 计算原始总用电负荷（基础日负荷曲线 + 高温非线性空调负荷）
    # 基础日双峰负荷（午间工商业 + 晚间居民商业）
    base_curve = (
        340.0
        + 150.0 * np.exp(-0.5 * ((hours - 12.5) / 3.2) ** 2)
        + 210.0 * np.exp(-0.5 * ((hours - 19.8) / 2.6) ** 2)
        - 75.0 * np.exp(-0.5 * ((hours - 4.0) / 2.2) ** 2)
    )
    # 高温空调负荷：超过 28℃ 开始明显起量，超过 35℃ 呈非线性加速暴增！
    temp_excess = np.maximum(0.0, temp - 28.0)
    ac_load = 21.0 * temp_excess + 1.45 * (np.maximum(0.0, temp - 34.0) ** 2)
    # 深夜空调需求略低，午后及晚间最旺
    ac_activity = 0.72 + 0.28 * np.sin(np.pi * np.clip((hours - 7.0) / 16.0, 0.0, 1.0))
    total_load = base_curve + ac_load * ac_activity + rng.normal(0.0, 6.0, n)
    total_load = np.clip(total_load, 220.0, 1280.0)

    tou_prices = _tou_price_curve(hours)

    profile: List[WeatherStep] = []
    for i in range(n):
        profile.append(
            WeatherStep(
                step=int(i),
                hour=round(float(hours[i]), 3),
                temperature_c=round(float(temp[i]), 2),
                irradiance_wm2=round(float(eff_irr[i]), 1),
                cloud_cover=round(float(cloud[i]), 3),
                wind_speed_ms=round(float(wind[i]), 2),
                pv_avail_kw=round(float(pv_avail[i]), 2),
                wind_avail_kw=round(float(wind_avail[i]), 2),
                base_load_kw=round(float(total_load[i]), 2),
                tou_price=round(float(tou_prices[i]), 3),
                event_tag=event_tags[i],
            )
        )
    return profile
