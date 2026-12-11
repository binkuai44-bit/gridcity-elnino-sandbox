"""
微电网物理参数、电气约束与经济指标配置文件。

本沙盒模拟一个 1 MW 级别的孤岛微电网 / 虚拟电厂 (VPP)，包含：
- 光伏电站 (PV): 600 kW
- 风力发电 (Wind): 400 kW
- 可控燃气轮机 (Gas Turbine, GT): 600 kW（受爬坡速率约束）
- 锂电储能系统 (BESS): 400 kW / 1200 kWh（受功率与 SOC 上下限约束）
- 常规负荷 + 可调空调负荷 (需求侧响应 DR)

你可以在这里直接修改装机容量、惯量常数 H、阻尼系数 D 或电价参数，
观察系统频率与调度结果的变化！
"""

from dataclasses import dataclass, asdict


@dataclass
class GridConfig:
    # === 时间步长配置 ===
    dt_minutes: float = 5.0           # 每个调度步长代表 5 分钟
    total_steps: int = 288            # 24 小时 = 288 个 5 分钟步长

    # === 电气基准与频率动态参数（摇摆方程） ===
    f_nominal: float = 50.0           # 额定系统频率 (Hz)
    s_base_kw: float = 1000.0         # 系统基准容量 (kVA / kW)
    h_base_s: float = 1.4             # 系统基础等效惯量常数 H_min (s)
    h_gt_max_s: float = 2.6           # 燃气轮机满载时提供的同步惯量 (s)
    h_vsg_s: float = 1.0              # 储能虚拟同步机 (VSG) 提供的虚拟惯量 (s)
    damping_d: float = 1.6            # 负荷频率阻尼系数 D (p.u.)
    f_safe_band: float = 0.20         # 频率优良安全带 ±0.20 Hz (49.8~50.2 Hz)
    f_warn_band: float = 0.35         # 频率预警带 ±0.35 Hz (49.65~50.35 Hz)
    f_trip_band: float = 0.50         # 频率事故红线 ±0.50 Hz (49.5 / 50.5 Hz 触发低频减载/切机)

    # === 新能源装机容量 ===
    pv_rated_kw: float = 600.0        # 光伏额定装机 (kW)
    pv_temp_coeff: float = 0.0045     # 光伏高温功率衰减系数 (%/℃, 超过25℃后衰减)
    wind_rated_kw: float = 400.0      # 风电额定装机 (kW)

    # === 燃气轮机 (可控同步机组) 参数 ===
    gt_min_kw: float = 0.0            # 最小出力 (kW)
    gt_max_kw: float = 600.0          # 最大出力 (kW)
    gt_ramp_kw_per_step: float = 55.0 # 爬坡速率上限 (kW / 5min) —— 突发扰动时的核心瓶颈
    gt_init_kw: float = 180.0         # 初始出力 (kW)

    # === 储能系统 (BESS) 参数 ===
    bess_power_kw: float = 400.0      # 最大充/放电功率 (kW)
    bess_capacity_kwh: float = 1200.0 # 储能总电量 (kWh)
    bess_soc_min: float = 0.10        # SOC 下限 (10%，防过放)
    bess_soc_max: float = 0.95        # SOC 上限 (95%，防过充)
    bess_soc_init: float = 0.50       # 初始 SOC (50%)
    bess_eta_ch: float = 0.94         # 充电效率
    bess_eta_dis: float = 0.94        # 放电效率

    # === 需求侧响应 (可调空调负荷 DR) ===
    dr_max_ratio: float = 0.20        # 最多可柔性削减当前总负荷的 20%
    dr_max_kw: float = 220.0          # 绝对最大削峰上限 (kW)

    # === 经济成本参数 (元 / kWh) ===
    cost_gt_per_kwh: float = 0.68     # 燃气轮机燃料+运维成本
    cost_bess_wear_per_kwh: float = 0.18  # 储能充放电循环折旧成本
    cost_dr_per_kwh: float = 1.15     # 柔性削减空调负荷的补贴激励成本
    cost_curtail_per_kwh: float = 0.35    # 弃风弃光惩罚成本
    cost_shed_per_kwh: float = 14.00      # 失负荷/拉闸限电 (VOLL) 巨额停电惩罚！

    @property
    def dt_hours(self) -> float:
        return self.dt_minutes / 60.0

    def to_dict(self) -> dict:
        return asdict(self)


DEFAULT_CONFIG = GridConfig()
