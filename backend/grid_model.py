"""
孤岛微电网 / 虚拟电厂 (VPP) 物理仿真引擎。

核心物理特性：
1. 燃气轮机爬坡约束：每 5 分钟出力变化量不能超过 gt_ramp_kw_per_step。
2. 储能电池能量守恒：受最大充放电功率、充放电效率、SOC 上下限严格约束。
3. 电力系统摇摆方程 (Swing Equation)：
      2 * H_eff * df/dt + D * (f - f0) = (Delta_P / S_base) * f0
   在每个调度步内对瞬时功率冲击做精细子步积分，计算真实频率波动与最低/最高频率极值 (Nadir / Zenith)。
4. 低频减载 (UFLS)：若系统缺额过大或频率跌破 49.50 Hz 红线，强制触发事故切负荷并计入高额停电惩罚。
"""

from dataclasses import dataclass, asdict
from typing import Optional
import numpy as np

from .config import GridConfig
from .weather import WeatherStep


@dataclass
class ControlAction:
    """控制器下发给微电网的调度指令。"""
    gt_target_kw: float      # 燃气轮机目标出力 (kW)
    bess_target_kw: float    # 储能目标功率 (kW，正=放电，负=充电)
    dr_target_kw: float      # 主动需求侧响应削峰量 (kW，>=0)
    note: str = ""           # 控制器决策说明（用于前端实时日志展示）


@dataclass
class GridState:
    """微电网当前物理运行状态。"""
    step: int = 0
    frequency_hz: float = 50.0
    gt_kw: float = 180.0
    bess_soc: float = 0.50
    total_cost: float = 0.0
    total_shed_kwh: float = 0.0
    total_curtail_kwh: float = 0.0
    total_dr_kwh: float = 0.0
    total_renewable_avail_kwh: float = 0.0
    total_renewable_used_kwh: float = 0.0
    max_freq_dev_hz: float = 0.0
    freq_violation_steps: int = 0   # 越出 ±0.20 Hz 安全带的步数
    trip_events: int = 0            # 触发 ±0.50 Hz 事故红线或失负荷的次数


@dataclass
class StepResult:
    """单步仿真输出，直接推送至前端 SCADA 大屏。"""
    step: int
    hour: float
    time_str: str
    # 气象与负荷
    temperature_c: float
    irradiance_wm2: float
    cloud_cover: float
    wind_speed_ms: float
    tou_price: float
    event_tag: str
    # 源网荷储实际功率 (kW)
    pv_avail_kw: float
    pv_used_kw: float
    wind_avail_kw: float
    wind_used_kw: float
    gt_kw: float
    bess_kw: float           # 正=放电，负=充电
    bess_soc: float          # 0~1
    base_load_kw: float
    dr_kw: float             # 柔性需求侧削减 (kW)
    shed_kw: float           # 事故强迫切负荷/停电 (kW)
    curtail_kw: float        # 弃风弃光 (kW)
    net_load_kw: float       # 净负荷 = 原始负荷 - 光伏可用 - 风电可用（鸭子曲线核心指标）
    # 频率与稳定性
    frequency_hz: float      # 步末频率 (Hz)
    freq_nadir_hz: float     # 本步内极端频率值（偏离 50Hz 最远的点）
    h_eff_s: float           # 当前系统等效惯量 (s)
    power_imbalance_kw: float
    status: str              # "NORMAL" | "WARNING" | "CRITICAL"
    # 经济与决策日志
    step_cost: float
    total_cost: float
    controller_note: str

    def to_dict(self) -> dict:
        return asdict(self)


class MicrogridPhysics:
    """孤岛微电网物理仿真对象。"""

    def __init__(self, config: GridConfig):
        self.cfg = config
        self.state = GridState(
            step=0,
            frequency_hz=config.f_nominal,
            gt_kw=config.gt_init_kw,
            bess_soc=config.bess_soc_init,
        )

    def reset(self) -> None:
        self.state = GridState(
            step=0,
            frequency_hz=self.cfg.f_nominal,
            gt_kw=self.cfg.gt_init_kw,
            bess_soc=self.cfg.bess_soc_init,
        )

    def step(
        self,
        weather: WeatherStep,
        action: ControlAction,
        gt_outage: bool = False,
        prev_pv_avail: Optional[float] = None,
    ) -> StepResult:
        """
        推进一个 5 分钟仿真步，严格施加所有电气与物理约束并积分摇摆方程。
        """
        cfg = self.cfg
        dt_h = cfg.dt_hours

        # 1. 燃气轮机实际出力（受爬坡率限制与故障停机约束）
        if gt_outage:
            gt_max_now = cfg.gt_max_kw * 0.45  # 模拟单机跳闸，可用容量骤降至 45%
        else:
            gt_max_now = cfg.gt_max_kw

        gt_low = max(cfg.gt_min_kw, self.state.gt_kw - cfg.gt_ramp_kw_per_step)
        gt_high = min(gt_max_now, self.state.gt_kw + cfg.gt_ramp_kw_per_step)
        gt_actual = float(np.clip(action.gt_target_kw, gt_low, gt_high))

        # 2. 主动需求侧响应 (DR) 约束
        dr_limit = min(cfg.dr_max_kw, weather.base_load_kw * cfg.dr_max_ratio)
        dr_actual = float(np.clip(action.dr_target_kw, 0.0, dr_limit))

        # 3. 储能电池 (BESS) 功率与 SOC 物理约束
        # 计算本步内不越过 SOC 上下限所允许的最大放电/充电功率
        max_dis_by_soc = (
            max(0.0, self.state.bess_soc - cfg.bess_soc_min)
            * cfg.bess_capacity_kwh
            * cfg.bess_eta_dis
            / dt_h
        )
        max_ch_by_soc = (
            max(0.0, cfg.bess_soc_max - self.state.bess_soc)
            * cfg.bess_capacity_kwh
            / (cfg.bess_eta_ch * dt_h)
        )
        p_bess_max_dis = min(cfg.bess_power_kw, max_dis_by_soc)
        p_bess_max_ch = min(cfg.bess_power_kw, max_ch_by_soc)

        bess_actual = float(np.clip(action.bess_target_kw, -p_bess_max_ch, p_bess_max_dis))

        # 4. 源荷实时功率平衡计算（先看自然平衡下的未补偿缺额/过剩）
        renewable_avail = weather.pv_avail_kw + weather.wind_avail_kw
        effective_load = weather.base_load_kw - dr_actual

        # 原始功率不平衡 Delta P = 总发电 - 总负荷（>0 发电过剩，<0 电力短缺）
        raw_imbalance = (renewable_avail + gt_actual + bess_actual) - effective_load

        # 5. 计算系统当前等效惯量 H_eff（同步机 + 储能虚拟同步机 VSG）
        # 当光伏/风电占比极高而燃机出力很低时，同步惯量变弱，频率抗冲击能力下降！
        gt_inertia_ratio = max(0.15, gt_actual / cfg.gt_max_kw)
        bess_vsg_online = 1.0 if (self.state.bess_soc > cfg.bess_soc_min + 0.02) else 0.25
        h_eff = cfg.h_base_s + cfg.h_gt_max_s * gt_inertia_ratio + cfg.h_vsg_s * bess_vsg_online

        # 突发光伏爬坡冲击项（如果本步光伏断崖式骤降，会带来额外瞬态频率冲击）
        pv_sudden_drop = 0.0
        if prev_pv_avail is not None and (prev_pv_avail - weather.pv_avail_kw) > 60.0:
            # 反映云层秒级遮挡时，慢速调节来不及完全抵消的瞬态扰动分量
            pv_sudden_drop = (prev_pv_avail - weather.pv_avail_kw) * 0.24

        # 真实微电网秒级随机微扰动（风速阵风 + 负荷投切纹波），让示波器频率呈现真实呼吸感
        jitter_amp = 10.0 + 18.0 * weather.cloud_cover + (weather.wind_avail_kw * 0.03)
        micro_jitter = float(np.sin(weather.step * 2.31 + 0.7) * jitter_amp * 0.65
                             + np.cos(weather.step * 5.17) * jitter_amp * 0.35)

        # 6. 通过摇摆方程子步积分求解本步频率轨迹与极值
        # 2*H_eff * df/dt + D_eff * (f - f0) = (Delta_P_transient / S_base) * f0
        f = self.state.frequency_hz
        f_extreme = f
        max_abs_dev = abs(f - cfg.f_nominal)

        curtail_kw = 0.0
        shed_kw = 0.0

        # 瞬态不平衡（含突发光伏骤降未及响应分量与秒级微扰动）
        transient_imbalance = raw_imbalance - pv_sudden_drop + micro_jitter

        # 数值积分 20 个 0.5 秒子步（10 秒瞬态窗口）
        d_tau = 0.5
        has_up_reserve = (p_bess_max_dis - bess_actual > 15.0) or (gt_high - gt_actual > 15.0)
        k_primary = 2.8 if has_up_reserve else 0.95

        for k in range(20):
            # 突发云遮冲击在前 4 秒最猛，随后被快速电力电子接口衰减
            shock_decay = np.exp(-k * d_tau / 2.8)
            # 若存在大缺额，前 3 秒先由惯量扛住，3 秒后低频减载/保护介入截断缺额
            deficit_relief = 1.0 if k < 6 else 0.35
            p_err_now = raw_imbalance * deficit_relief - pv_sudden_drop * shock_decay + micro_jitter * shock_decay
            df_now = f - cfg.f_nominal
            # 一次调频反馈（含储能下垂控制）
            p_droop = -k_primary * df_now * (cfg.s_base_kw / cfg.f_nominal) * 3.0
            # 低频减载 (UFLS) 保护动作：跌破 49.5Hz 时自动切负荷托底，避免频率无限塌陷
            p_ufls = 0.0
            if f < (cfg.f_nominal - cfg.f_trip_band):
                p_ufls = (cfg.f_nominal - cfg.f_trip_band - f) * 520.0
            p_net = p_err_now + p_droop + p_ufls

            # 摇摆方程导数
            df_dt = ((p_net / cfg.s_base_kw) * cfg.f_nominal - cfg.damping_d * df_now) / (2.0 * h_eff)
            f = float(np.clip(f + df_dt * d_tau, 48.6, 51.4))

            if abs(f - cfg.f_nominal) > max_abs_dev:
                max_abs_dev = abs(f - cfg.f_nominal)
                f_extreme = f

        # 7. 稳态保护动作：弃风弃光 vs 低频减载 (UFLS)
        # 微小功率偏差 (±15 kW 以内) 由系统一次调频与负荷阻尼自然吸收，不会触发拉闸停电
        droop_deadband_kw = 18.0
        if raw_imbalance > droop_deadband_kw:
            # 发电过剩超过调节裕量：优先弃风弃光以防止频率飞升
            curtail_kw = min(renewable_avail, raw_imbalance - droop_deadband_kw)
            post_imbalance = raw_imbalance - curtail_kw
        elif raw_imbalance < -droop_deadband_kw:
            # 电力缺口超出一次调频承受范围：必须触发切负荷（拉闸限电）来挽救电网！
            shed_kw = abs(raw_imbalance) - droop_deadband_kw
            post_imbalance = -droop_deadband_kw
        else:
            post_imbalance = raw_imbalance

        # 即使稳态算平了，如果瞬态频率跌破 49.50 Hz 红线，也会触发低频减载保护动作
        if f_extreme < (cfg.f_nominal - cfg.f_trip_band) and shed_kw < 25.0:
            ufls_extra = min(effective_load * 0.12, (cfg.f_nominal - cfg.f_trip_band - f_extreme) * 240.0)
            shed_kw += ufls_extra

        # 按比例分配光伏与风电实际消纳量
        if renewable_avail > 1e-6:
            used_ratio = max(0.0, (renewable_avail - curtail_kw) / renewable_avail)
            pv_used = weather.pv_avail_kw * used_ratio
            wind_used = weather.wind_avail_kw * used_ratio
        else:
            pv_used = 0.0
            wind_used = 0.0

        # 保护动作后，步末频率回稳（但若存在严重失负荷或过剩仍保留残余偏差）
        f_settled = cfg.f_nominal + (post_imbalance / cfg.s_base_kw) * 1.8 - (shed_kw / cfg.s_base_kw) * 1.1
        if abs(f_extreme - cfg.f_nominal) > 0.15:
            # 保留一部分本步动态波动以便在示波器上清晰看到频率响应轨迹
            f_display = 0.45 * f_settled + 0.55 * f_extreme
        else:
            f_display = 0.70 * f_settled + 0.30 * f_extreme
        f_display = float(np.clip(f_display, 48.2, 51.8))

        # 8. 更新储能 SOC
        if bess_actual >= 0.0:
            delta_soc = -(bess_actual * dt_h) / (cfg.bess_capacity_kwh * cfg.bess_eta_dis)
        else:
            delta_soc = (-bess_actual * dt_h * cfg.bess_eta_ch) / cfg.bess_capacity_kwh
        new_soc = float(np.clip(self.state.bess_soc + delta_soc, cfg.bess_soc_min, cfg.bess_soc_max))

        # 9. 本步经济成本核算 (元)
        # 燃机燃料成本 + 储能充放损耗 + 需求侧响应补贴 + 弃风弃光惩罚 + 停电巨额惩罚
        step_cost = (
            gt_actual * dt_h * cfg.cost_gt_per_kwh
            + abs(bess_actual) * dt_h * cfg.cost_bess_wear_per_kwh
            + dr_actual * dt_h * cfg.cost_dr_per_kwh
            + curtail_kw * dt_h * cfg.cost_curtail_per_kwh
            + shed_kw * dt_h * cfg.cost_shed_per_kwh
        )

        # 10. 判定运行安全等级
        dev_now = max(abs(f_display - cfg.f_nominal), abs(f_extreme - cfg.f_nominal))
        if shed_kw > 5.0 or dev_now >= cfg.f_trip_band:
            status = "CRITICAL"
        elif dev_now >= cfg.f_safe_band or dr_actual > 30.0 or new_soc <= cfg.bess_soc_min + 0.03:
            status = "WARNING"
        else:
            status = "NORMAL"

        # 11. 累加统计状态
        self.state.step = weather.step + 1
        self.state.frequency_hz = f_display
        self.state.gt_kw = gt_actual
        self.state.bess_soc = new_soc
        self.state.total_cost += step_cost
        self.state.total_shed_kwh += shed_kw * dt_h
        self.state.total_curtail_kwh += curtail_kw * dt_h
        self.state.total_dr_kwh += dr_actual * dt_h
        self.state.total_renewable_avail_kwh += renewable_avail * dt_h
        self.state.total_renewable_used_kwh += (pv_used + wind_used) * dt_h
        self.state.max_freq_dev_hz = max(self.state.max_freq_dev_hz, dev_now)
        if dev_now >= cfg.f_safe_band:
            self.state.freq_violation_steps += 1
        if status == "CRITICAL":
            self.state.trip_events += 1

        hh = int(weather.hour)
        mm = int(round((weather.hour - hh) * 60))
        if mm == 60:
            hh += 1
            mm = 0
        time_str = f"{hh:02d}:{mm:02d}"

        return StepResult(
            step=weather.step,
            hour=weather.hour,
            time_str=time_str,
            temperature_c=weather.temperature_c,
            irradiance_wm2=weather.irradiance_wm2,
            cloud_cover=weather.cloud_cover,
            wind_speed_ms=weather.wind_speed_ms,
            tou_price=weather.tou_price,
            event_tag=weather.event_tag,
            pv_avail_kw=round(weather.pv_avail_kw, 1),
            pv_used_kw=round(pv_used, 1),
            wind_avail_kw=round(weather.wind_avail_kw, 1),
            wind_used_kw=round(wind_used, 1),
            gt_kw=round(gt_actual, 1),
            bess_kw=round(bess_actual, 1),
            bess_soc=round(new_soc, 4),
            base_load_kw=round(weather.base_load_kw, 1),
            dr_kw=round(dr_actual, 1),
            shed_kw=round(shed_kw, 1),
            curtail_kw=round(curtail_kw, 1),
            net_load_kw=round(weather.base_load_kw - renewable_avail, 1),
            frequency_hz=round(f_display, 3),
            freq_nadir_hz=round(f_extreme, 3),
            h_eff_s=round(h_eff, 2),
            power_imbalance_kw=round(transient_imbalance, 1),
            status=status,
            step_cost=round(step_cost, 2),
            total_cost=round(self.state.total_cost, 2),
            controller_note=action.note,
        )

    def get_summary(self) -> dict:
        """汇总当前已完成步数的核心电气与经济 KPI 评分。"""
        s = self.state
        ren_rate = (
            (s.total_renewable_used_kwh / s.total_renewable_avail_kwh * 100.0)
            if s.total_renewable_avail_kwh > 1e-6
            else 100.0
        )
        # 综合得分 (0~100): 扣分项来自停电失负荷、最大频率越限、运行成本
        score = 100.0
        score -= min(45.0, s.total_shed_kwh * 0.18)
        score -= min(25.0, max(0.0, s.max_freq_dev_hz - 0.15) * 45.0)
        score -= min(15.0, s.trip_events * 1.5)
        score -= min(15.0, max(0.0, (s.total_cost - 4500.0) / 800.0))
        score = round(max(0.0, min(100.0, score)), 1)

        return {
            "steps_completed": s.step,
            "total_cost_yuan": round(s.total_cost, 1),
            "total_shed_kwh": round(s.total_shed_kwh, 1),
            "total_curtail_kwh": round(s.total_curtail_kwh, 1),
            "total_dr_kwh": round(s.total_dr_kwh, 1),
            "renewable_utilization_pct": round(ren_rate, 1),
            "max_freq_dev_hz": round(s.max_freq_dev_hz, 3),
            "freq_violation_steps": s.freq_violation_steps,
            "trip_events": s.trip_events,
            "final_soc_pct": round(s.bess_soc * 100.0, 1),
            "overall_score": score,
        }
