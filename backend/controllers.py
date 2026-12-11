"""
微电网调度控制器模块：同台 PK 的三种调度策略。

1. RulePIDController（经典规则 + PID 调频控制）
   - 仅根据“当前时刻”的功率缺口与频率偏差做被动反馈调节；
   - 不具备气象/负荷前瞻能力，遇到突发光伏断崖或晚高峰容易触及燃机爬坡上限或储能提前见底。

2. MPCController（模型预测控制 / Model Predictive Control）
   - 基于未来 Np=24 步（2小时）的短时气象与负荷预测；
   - 使用 SciPy HiGHS 线性规划求解器实时求解多步最优经济与安全调度；
   - 能提前预充电、提前抬升燃机爬坡、平滑调用柔性空调负荷，兼顾 50Hz 稳频与低成本。

3. ManualController（人工调度员模式）
   - 由前端操作员手动拉动滑块，亲自对抗厄尔尼诺极端天气！
"""

from typing import List, Optional
import numpy as np
from scipy.optimize import linprog

from .config import GridConfig
from .weather import WeatherStep
from .grid_model import ControlAction, GridState


class BaseController:
    name: str = "base"

    def reset(self) -> None:
        pass

    def compute_action(
        self,
        state: GridState,
        weather_now: WeatherStep,
        forecast: List[WeatherStep],
        gt_outage: bool = False,
        manual_cmd: Optional[dict] = None,
    ) -> ControlAction:
        raise NotImplementedError


class RulePIDController(BaseController):
    """
    经典规则 + PID 二次调频控制器（被动响应基准）。
    """

    name = "pid"

    def __init__(self, config: GridConfig):
        self.cfg = config
        self.integral_df = 0.0
        self.prev_df = 0.0

    def reset(self) -> None:
        self.integral_df = 0.0
        self.prev_df = 0.0

    def compute_action(
        self,
        state: GridState,
        weather_now: WeatherStep,
        forecast: List[WeatherStep],
        gt_outage: bool = False,
        manual_cmd: Optional[dict] = None,
    ) -> ControlAction:
        cfg = self.cfg
        dt_h = cfg.dt_hours

        # 1. PID 频率偏差补偿量（负反馈：频率偏低则增发，频率偏高则减发）
        df = state.frequency_hz - cfg.f_nominal
        self.integral_df = float(np.clip(self.integral_df + df * 0.5, -1.5, 1.5))
        deriv_df = df - self.prev_df
        self.prev_df = df

        kp, ki, kd = 220.0, 90.0, 45.0
        pid_corr_kw = -(kp * df + ki * self.integral_df + kd * deriv_df)

        # 2. 当前净负荷（完全不看未来预测，只看当下）
        ren_avail = weather_now.pv_avail_kw + weather_now.wind_avail_kw
        net_load = weather_now.base_load_kw - ren_avail + pid_corr_kw

        # 计算当前储能一步可用充放电能力
        max_dis = min(
            cfg.bess_power_kw,
            max(0.0, state.bess_soc - cfg.bess_soc_min)
            * cfg.bess_capacity_kwh
            * cfg.bess_eta_dis
            / dt_h,
        )
        max_ch = min(
            cfg.bess_power_kw,
            max(0.0, cfg.bess_soc_max - state.bess_soc)
            * cfg.bess_capacity_kwh
            / (cfg.bess_eta_ch * dt_h),
        )
        gt_cap = cfg.gt_max_kw * (0.45 if gt_outage else 1.0)
        gt_max_step = min(gt_cap, state.gt_kw + cfg.gt_ramp_kw_per_step)
        gt_min_step = max(cfg.gt_min_kw, state.gt_kw - cfg.gt_ramp_kw_per_step)
        dr_limit = min(cfg.dr_max_kw, weather_now.base_load_kw * cfg.dr_max_ratio)

        note = "规则+PID：按当前净负荷实时追踪平衡"

        if net_load <= 0.0:
            # 发电富余：压低燃机出力以节省眼前燃料，多余绿电尽量充入储能
            gt_target = max(gt_min_step, 40.0)
            surplus = -net_load + gt_target
            bess_target = -min(max_ch, surplus)
            dr_target = 0.0
            if surplus > max_ch + 20.0:
                note = "规则+PID：新能源过剩且储能满载，产生弃风弃光"
            else:
                note = "规则+PID：绿电富余，压低燃机并贪婪充电"
        else:
            # 负荷大于新能源：优先让储能承担 45% 缺口，燃机跟进 55%（无前瞻规划，易在晚高峰耗尽 SOC）
            if state.bess_soc > 0.22:
                bess_want = min(max_dis, net_load * 0.45)
                gt_want = net_load - bess_want
                gt_target = float(np.clip(gt_want, gt_min_step, gt_max_step))
                # 如果燃机爬坡追不上，储能临时兜底
                rem = net_load - gt_target
                bess_target = float(np.clip(rem, -max_ch, max_dis))
                still_short = rem - bess_target
                dr_target = float(np.clip(still_short * 0.85, 0.0, dr_limit)) if still_short > 5.0 else 0.0
                if still_short > 15.0:
                    note = "规则+PID：燃机爬坡受限！紧急动用储能与空调削峰"
                elif bess_target > 110.0:
                    note = "规则+PID：储能大功率放电顶峰（未预留后续裕量）"
            else:
                # 储能见底后被迫全力拉升燃机并被动切空调
                gt_target = gt_max_step
                rem = net_load - gt_target
                bess_target = float(np.clip(rem, -max_ch, max_dis))
                still_short = rem - bess_target
                dr_target = float(np.clip(still_short, 0.0, dr_limit)) if still_short > 0.0 else 0.0
                note = "规则+PID：储能低电量告警！燃机满爬坡 + 紧急需求侧削峰"

        return ControlAction(
            gt_target_kw=round(float(gt_target), 2),
            bess_target_kw=round(float(bess_target), 2),
            dr_target_kw=round(float(dr_target), 2),
            note=note,
        )


class MPCController(BaseController):
    """
    模型预测控制 (MPC) 滚动优化调度器。

    在每个 5 分钟步长上，向前看 Np = 36 步（3 小时）的气象与负荷预测，
    求解带精确物理约束（燃机爬坡、储能 SOC 动力学、需求侧限额）的线性规划 (LP)，
    仅执行第一步最优控制量，下一步重新滚动优化！
    """

    name = "mpc"

    def __init__(self, config: GridConfig, horizon: int = 36):
        self.cfg = config
        self.horizon = horizon

    def reset(self) -> None:
        pass

    def compute_action(
        self,
        state: GridState,
        weather_now: WeatherStep,
        forecast: List[WeatherStep],
        gt_outage: bool = False,
        manual_cmd: Optional[dict] = None,
    ) -> ControlAction:
        cfg = self.cfg
        dt_h = cfg.dt_hours

        # 取未来 H 步预测序列（包含当前步）
        window = forecast[: self.horizon]
        if not window:
            window = [weather_now]
        H = len(window)

        # 每步 7 个决策变量：
        # 0: P_gt    (燃机出力 kW)
        # 1: P_ch    (储能充电功率 kW >=0)
        # 2: P_dis   (储能放电功率 kW >=0)
        # 3: P_dr    (柔性需求侧响应 kW >=0)
        # 4: P_shed  (事故强迫切负荷 kW >=0)
        # 5: P_curt  (弃风弃光 kW >=0)
        # 6: E_bess  (步末储能电量 kWh)
        n_vars_per_step = 7
        n_vars = H * n_vars_per_step

        def idx(k: int, offset: int) -> int:
            return k * n_vars_per_step + offset

        c = np.zeros(n_vars, dtype=float)
        bounds = []

        e_min = cfg.bess_soc_min * cfg.bess_capacity_kwh
        e_max = cfg.bess_soc_max * cfg.bess_capacity_kwh
        e_init = state.bess_soc * cfg.bess_capacity_kwh
        gt_cap = cfg.gt_max_kw * (0.45 if gt_outage else 1.0)

        # 构建目标函数系数与变量边界
        for k, w in enumerate(window):
            # 略微对远期成本打折并赋予终端蓄电价值（防止在窗口末尾把电池放光）
            dr_cap = min(cfg.dr_max_kw, w.base_load_kw * cfg.dr_max_ratio)
            ren_avail = w.pv_avail_kw + w.wind_avail_kw

            # 给燃机加极微小的平滑偏好与电价协同，优先在低谷/新能源充足时蓄电
            c[idx(k, 0)] = cfg.cost_gt_per_kwh * dt_h
            c[idx(k, 1)] = (cfg.cost_bess_wear_per_kwh * 0.95) * dt_h
            c[idx(k, 2)] = (cfg.cost_bess_wear_per_kwh * 1.05) * dt_h
            c[idx(k, 3)] = cfg.cost_dr_per_kwh * dt_h
            c[idx(k, 4)] = cfg.cost_shed_per_kwh * dt_h * 1.5  # 严防失负荷停电！
            c[idx(k, 5)] = cfg.cost_curtail_per_kwh * dt_h
            # 奖励在窗口内维持合理的储能安全备用，避免无故耗尽 SOC
            if k == H - 1:
                # 终端储能影子价值：鼓励在窗口结束时保留可观电量应对未来未知风险
                c[idx(k, 6)] = -0.52
            else:
                # 轻微奖励保持安全备用水平（特别是面对强厄尔尼诺晚高峰）
                c[idx(k, 6)] = -0.008

            bounds.extend([
                (cfg.gt_min_kw, gt_cap),             # P_gt
                (0.0, cfg.bess_power_kw),            # P_ch
                (0.0, cfg.bess_power_kw),            # P_dis
                (0.0, dr_cap),                       # P_dr
                (0.0, w.base_load_kw),               # P_shed
                (0.0, max(0.0, ren_avail)),          # P_curt
                (e_min, e_max),                      # E_bess
            ])

        # 等式约束 A_eq * x = b_eq
        # 1) 每步功率平衡：P_gt - P_ch + P_dis + P_dr + P_shed - P_curt = base_load - ren_avail
        # 2) 每步储能能量守恒：E_k - E_{k-1} - dt*eta_c*P_ch + (dt/eta_d)*P_dis = 0
        n_eq = 2 * H
        A_eq = np.zeros((n_eq, n_vars), dtype=float)
        b_eq = np.zeros(n_eq, dtype=float)

        # 微小频率二次调频修正量叠加到当前步 k=0，保证频率精确锚定 50.00 Hz
        df = state.frequency_hz - cfg.f_nominal
        freq_trim_kw = float(np.clip(-df * 140.0, -45.0, 45.0))

        for k, w in enumerate(window):
            ren_avail = w.pv_avail_kw + w.wind_avail_kw
            net_demand = w.base_load_kw - ren_avail + (freq_trim_kw if k == 0 else 0.0)

            # 功率平衡等式
            row_p = 2 * k
            A_eq[row_p, idx(k, 0)] = 1.0
            A_eq[row_p, idx(k, 1)] = -1.0
            A_eq[row_p, idx(k, 2)] = 1.0
            A_eq[row_p, idx(k, 3)] = 1.0
            A_eq[row_p, idx(k, 4)] = 1.0
            A_eq[row_p, idx(k, 5)] = -1.0
            b_eq[row_p] = net_demand

            # 储能电量递推等式
            row_e = 2 * k + 1
            A_eq[row_e, idx(k, 6)] = 1.0
            A_eq[row_e, idx(k, 1)] = -dt_h * cfg.bess_eta_ch
            A_eq[row_e, idx(k, 2)] = dt_h / cfg.bess_eta_dis
            if k == 0:
                b_eq[row_e] = e_init
            else:
                A_eq[row_e, idx(k - 1, 6)] = -1.0
                b_eq[row_e] = 0.0

        # 不等式约束 A_ub * x <= b_ub
        # 燃机爬坡速率约束：|P_gt[k] - P_gt[k-1]| <= ramp
        n_ub = 2 * H
        A_ub = np.zeros((n_ub, n_vars), dtype=float)
        b_ub = np.zeros(n_ub, dtype=float)
        ramp = cfg.gt_ramp_kw_per_step

        for k in range(H):
            row_up = 2 * k
            row_dn = 2 * k + 1
            if k == 0:
                A_ub[row_up, idx(0, 0)] = 1.0
                b_ub[row_up] = state.gt_kw + ramp
                A_ub[row_dn, idx(0, 0)] = -1.0
                b_ub[row_dn] = -state.gt_kw + ramp
            else:
                A_ub[row_up, idx(k, 0)] = 1.0
                A_ub[row_up, idx(k - 1, 0)] = -1.0
                b_ub[row_up] = ramp
                A_ub[row_dn, idx(k, 0)] = -1.0
                A_ub[row_dn, idx(k - 1, 0)] = 1.0
                b_ub[row_dn] = ramp

        res = linprog(
            c=c,
            A_ub=A_ub,
            b_ub=b_ub,
            A_eq=A_eq,
            b_eq=b_eq,
            bounds=bounds,
            method="highs",
        )

        if not res.success or res.x is None:
            # 极端不可行兜底策略
            fallback = RulePIDController(cfg)
            act = fallback.compute_action(state, weather_now, forecast, gt_outage=gt_outage)
            act.note = "MPC 求解兜底切换至安全调频模式"
            return act

        x = res.x
        p_gt_0 = float(x[idx(0, 0)])
        p_ch_0 = float(x[idx(0, 1)])
        p_dis_0 = float(x[idx(0, 2)])
        p_dr_0 = float(x[idx(0, 3)])
        p_bess_0 = p_dis_0 - p_ch_0

        # 生成人类可读的 MPC 决策解释日志（让用户直观理解为什么 MPC 更聪明！）
        future_net_loads = [w.base_load_kw - (w.pv_avail_kw + w.wind_avail_kw) for w in window]
        now_net = future_net_loads[0]
        peak_future_net = max(future_net_loads)

        if p_dr_0 > 15.0:
            note = f"MPC 滚动优化：平滑启动空调需求侧响应 (-{p_dr_0:.0f} kW)，守住 50Hz 与零停电"
        elif (peak_future_net - now_net) > 180.0 and p_ch_0 > 20.0:
            note = f"MPC 前瞻预警：预判未来 3h 净负荷将飙升至 {peak_future_net:.0f} kW，提前储能蓄电！"
        elif (peak_future_net - now_net) > 160.0 and (p_gt_0 - state.gt_kw) > 18.0:
            note = "MPC 前瞻爬坡：预判光伏退坡/云遮冲击，提前抬升燃机出力并增强惯量"
        elif p_dis_0 > 80.0:
            note = f"MPC 经济顶峰：储能受控放电 {p_dis_0:.0f} kW，精准平滑尖峰负荷"
        elif p_ch_0 > 30.0:
            note = f"MPC 绿电消纳：高效吸收新能源富余电力 +{p_ch_0:.0f} kW 充入储能"
        else:
            note = "MPC 滚动优化：源网荷储处于最优经济平衡点"

        return ControlAction(
            gt_target_kw=round(p_gt_0, 2),
            bess_target_kw=round(p_bess_0, 2),
            dr_target_kw=round(p_dr_0, 2),
            note=note,
        )


class ManualController(BaseController):
    """人工调度员模式：直接执行操作员通过前端滑块下发的指令。"""

    name = "manual"

    def __init__(self, config: GridConfig):
        self.cfg = config

    def compute_action(
        self,
        state: GridState,
        weather_now: WeatherStep,
        forecast: List[WeatherStep],
        gt_outage: bool = False,
        manual_cmd: Optional[dict] = None,
    ) -> ControlAction:
        cmd = manual_cmd or {}
        gt_t = float(cmd.get("gt_target_kw", state.gt_kw))
        bess_t = float(cmd.get("bess_target_kw", 0.0))
        dr_t = float(cmd.get("dr_target_kw", 0.0))
        return ControlAction(
            gt_target_kw=gt_t,
            bess_target_kw=bess_t,
            dr_target_kw=dr_t,
            note=f"人工调度：燃机目标 {gt_t:.0f}kW | 储能 {bess_t:+.0f}kW | 空调削峰 {dr_t:.0f}kW",
        )


def create_controller(mode: str, config: GridConfig) -> BaseController:
    if mode == "mpc":
        return MPCController(config)
    if mode == "manual":
        return ManualController(config)
    return RulePIDController(config)
