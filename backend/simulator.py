"""
实时仿真会话管理器与 PID vs MPC 一键同场 PK 引擎。

职责：
1. 维护当前互动沙盒的微电网物理实例、控制器、气象剧本、历史轨迹；
2. 支持运行中途无缝切换控制器（PID <-> MPC <-> 手动模式）并即时对比；
3. 支持运行中途手动注入极端扰动（突发乌云、叠加+4℃热浪、静稳无风、燃机单机跳闸）；
4. 提供 run_benchmark_pk()：在同一场极端天气剧本下分别完整跑完 24 小时，
   直接输出 PID vs MPC 全维度曲线与评分结算单！
"""

from dataclasses import replace
from typing import Dict, List, Optional
import numpy as np

from .config import DEFAULT_CONFIG, GridConfig
from .weather import SCENARIOS, WeatherStep, generate_scenario_profile
from .grid_model import MicrogridPhysics, StepResult
from .controllers import BaseController, create_controller


class SandboxSession:
    """单用户实时沙盒会话状态。"""

    def __init__(self, config: GridConfig = DEFAULT_CONFIG):
        self.cfg = config
        self.scenario_id: str = "el_nino_composite"
        self.el_nino_oni: float = SCENARIOS[self.scenario_id]["oni"]
        self.controller_mode: str = "mpc"

        self.physics = MicrogridPhysics(self.cfg)
        self.controller: BaseController = create_controller(self.controller_mode, self.cfg)
        self.profile: List[WeatherStep] = []
        self.history: List[dict] = []

        # 运行中动态叠加的极端扰动状态（持续若干步后自动恢复）
        self.active_injections: Dict[str, int] = {
            "cloud_burst": 0,   # 剩余步数：突发超级乌云遮挡
            "heat_spike": 0,    # 剩余步数：额外 +4.5℃ 极端热浪
            "wind_lull": 0,     # 剩余步数：风速瞬间归零
            "gt_outage": 0,     # 剩余步数：燃机单机故障跳闸（出力上限腰斩）
        }
        self.manual_cmd: dict = {
            "gt_target_kw": self.cfg.gt_init_kw,
            "bess_target_kw": 0.0,
            "dr_target_kw": 0.0,
        }

        self.reset(self.scenario_id, self.controller_mode, self.el_nino_oni)

    def reset(
        self,
        scenario_id: Optional[str] = None,
        controller_mode: Optional[str] = None,
        el_nino_oni: Optional[float] = None,
    ) -> dict:
        if scenario_id and scenario_id in SCENARIOS:
            self.scenario_id = scenario_id
        if el_nino_oni is not None:
            self.el_nino_oni = float(np.clip(el_nino_oni, 0.0, 3.5))
        elif scenario_id in SCENARIOS:
            self.el_nino_oni = float(SCENARIOS[self.scenario_id]["oni"])

        if controller_mode in ("pid", "mpc", "manual"):
            self.controller_mode = controller_mode

        self.physics.reset()
        self.controller = create_controller(self.controller_mode, self.cfg)
        self.profile = generate_scenario_profile(
            self.scenario_id, self.cfg, el_nino_intensity=self.el_nino_oni
        )
        self.history = []
        for k in self.active_injections:
            self.active_injections[k] = 0

        self.manual_cmd = {
            "gt_target_kw": self.cfg.gt_init_kw,
            "bess_target_kw": 0.0,
            "dr_target_kw": 0.0,
        }
        return self.get_snapshot()

    def set_controller(self, mode: str) -> dict:
        if mode in ("pid", "mpc", "manual"):
            self.controller_mode = mode
            self.controller = create_controller(mode, self.cfg)
            if mode == "manual":
                # 切到手动模式时，滑块平滑继承当前物理出力，避免瞬间跳变
                self.manual_cmd["gt_target_kw"] = round(self.physics.state.gt_kw, 1)
                self.manual_cmd["bess_target_kw"] = 0.0
                self.manual_cmd["dr_target_kw"] = 0.0
        return self.get_snapshot()

    def set_manual_command(self, gt_target_kw: float, bess_target_kw: float, dr_target_kw: float) -> None:
        self.manual_cmd = {
            "gt_target_kw": float(np.clip(gt_target_kw, self.cfg.gt_min_kw, self.cfg.gt_max_kw)),
            "bess_target_kw": float(np.clip(bess_target_kw, -self.cfg.bess_power_kw, self.cfg.bess_power_kw)),
            "dr_target_kw": float(np.clip(dr_target_kw, 0.0, self.cfg.dr_max_kw)),
        }

    def inject_event(self, event_type: str, duration_steps: int = 12) -> dict:
        """
        向运行中的电网注入突发极端事件（默认持续 12 步 = 1 小时）。
        """
        if event_type in self.active_injections:
            self.active_injections[event_type] = max(self.active_injections[event_type], duration_steps)
        return self.get_snapshot()

    def _apply_live_injections(self, w: WeatherStep, steps_ahead: int = 0) -> WeatherStep:
        """将当前仍生效的手动极端扰动叠加到气象数据上。"""
        mod = replace(w)
        tags = [w.event_tag] if w.event_tag else []

        if self.active_injections["cloud_burst"] > steps_ahead:
            mod.cloud_cover = max(mod.cloud_cover, 0.86)
            mod.irradiance_wm2 = round(mod.irradiance_wm2 * 0.22, 1)
            mod.pv_avail_kw = round(mod.pv_avail_kw * 0.22, 2)
            tags.append("[注入] 超级积雨云遮挡 -78%")

        if self.active_injections["heat_spike"] > steps_ahead:
            mod.temperature_c = round(mod.temperature_c + 4.5, 2)
            mod.base_load_kw = round(min(1320.0, mod.base_load_kw + 155.0), 2)
            mod.pv_avail_kw = round(mod.pv_avail_kw * 0.94, 2)
            tags.append("[注入] +4.5℃ 极端热浪")

        if self.active_injections["wind_lull"] > steps_ahead:
            mod.wind_speed_ms = 0.8
            mod.wind_avail_kw = 0.0
            tags.append("[注入] 大气静稳风电归零")

        if self.active_injections["gt_outage"] > steps_ahead:
            tags.append("[注入] 燃机单机跳闸 (容量45%)")

        mod.event_tag = " | ".join(tags)
        return mod

    def advance(self, n_steps: int = 1) -> dict:
        """向前推进 n_steps 个仿真步并返回最新帧与汇总。"""
        new_frames: List[dict] = []
        n_steps = int(np.clip(n_steps, 1, 24))

        for _ in range(n_steps):
            idx = self.physics.state.step
            if idx >= self.cfg.total_steps:
                break

            weather_now = self._apply_live_injections(self.profile[idx], steps_ahead=0)
            gt_outage_now = self.active_injections["gt_outage"] > 0

            # 为 MPC 构造未来前瞻窗口（当前已知的实时扰动会在未来几步中延续）
            forecast_horizon = 36
            raw_slice = self.profile[idx : min(self.cfg.total_steps, idx + forecast_horizon)]
            forecast = [
                self._apply_live_injections(w, steps_ahead=k) for k, w in enumerate(raw_slice)
            ]

            prev_pv = self.history[-1]["pv_avail_kw"] if self.history else None

            action = self.controller.compute_action(
                state=self.physics.state,
                weather_now=weather_now,
                forecast=forecast,
                gt_outage=gt_outage_now,
                manual_cmd=self.manual_cmd,
            )

            res: StepResult = self.physics.step(
                weather=weather_now,
                action=action,
                gt_outage=gt_outage_now,
                prev_pv_avail=prev_pv,
            )

            # 递减突发扰动剩余时长
            for k in self.active_injections:
                if self.active_injections[k] > 0:
                    self.active_injections[k] -= 1

            frame = res.to_dict()
            self.history.append(frame)
            new_frames.append(frame)

        return {
            "frames": new_frames,
            "latest": self.history[-1] if self.history else None,
            "summary": self.physics.get_summary(),
            "done": self.physics.state.step >= self.cfg.total_steps,
            "active_injections": dict(self.active_injections),
            "controller_mode": self.controller_mode,
        }

    def get_snapshot(self) -> dict:
        return {
            "scenario_id": self.scenario_id,
            "scenario_meta": SCENARIOS[self.scenario_id],
            "el_nino_oni": self.el_nino_oni,
            "controller_mode": self.controller_mode,
            "config": self.cfg.to_dict(),
            "active_injections": dict(self.active_injections),
            "manual_cmd": dict(self.manual_cmd),
            "summary": self.physics.get_summary(),
            "latest": self.history[-1] if self.history else None,
            "history": self.history,
            "done": self.physics.state.step >= self.cfg.total_steps,
            "total_steps": self.cfg.total_steps,
            # 提供全天天气轮廓（供前端做进度条/预告预览）
            "weather_preview": [
                {
                    "step": w.step,
                    "hour": w.hour,
                    "temperature_c": w.temperature_c,
                    "pv_avail_kw": w.pv_avail_kw,
                    "wind_avail_kw": w.wind_avail_kw,
                    "base_load_kw": w.base_load_kw,
                }
                for w in self.profile[::4]  # 每 20 分钟采样一个预览点，减小体积
            ],
        }


def run_benchmark_pk(
    scenario_id: str,
    el_nino_oni: Optional[float] = None,
    config: GridConfig = DEFAULT_CONFIG,
) -> dict:
    """
    一键同剧本 24 小时完整对战 PK：PID vs MPC！
    保证两者面对 100% 相同的厄尔尼诺气象与负荷曲线。
    """
    profile = generate_scenario_profile(scenario_id, config, el_nino_intensity=el_nino_oni)

    results = {}
    for mode in ("pid", "mpc"):
        phys = MicrogridPhysics(config)
        ctrl = create_controller(mode, config)
        series = []
        prev_pv = None

        for i, w in enumerate(profile):
            forecast = profile[i : min(len(profile), i + 36)]
            act = ctrl.compute_action(phys.state, w, forecast)
            step_res = phys.step(w, act, prev_pv_avail=prev_pv)
            prev_pv = w.pv_avail_kw
            # 隔步采样给 PK 对比图（144点，每10分钟一点，兼顾精度与响应速度）
            if i % 2 == 0 or step_res.status == "CRITICAL":
                series.append({
                    "hour": step_res.hour,
                    "time_str": step_res.time_str,
                    "frequency_hz": step_res.frequency_hz,
                    "freq_nadir_hz": step_res.freq_nadir_hz,
                    "bess_soc": round(step_res.bess_soc * 100.0, 1),
                    "shed_kw": step_res.shed_kw,
                    "gt_kw": step_res.gt_kw,
                    "bess_kw": step_res.bess_kw,
                    "dr_kw": step_res.dr_kw,
                    "net_load_kw": step_res.net_load_kw,
                })

        results[mode] = {
            "summary": phys.get_summary(),
            "series": series,
        }

    pid_sum = results["pid"]["summary"]
    mpc_sum = results["mpc"]["summary"]
    cost_saved = round(pid_sum["total_cost_yuan"] - mpc_sum["total_cost_yuan"], 1)
    cost_saved_pct = (
        round(cost_saved / pid_sum["total_cost_yuan"] * 100.0, 1)
        if pid_sum["total_cost_yuan"] > 1e-6
        else 0.0
    )
    shed_reduced = round(pid_sum["total_shed_kwh"] - mpc_sum["total_shed_kwh"], 1)

    return {
        "scenario_id": scenario_id,
        "scenario_name": SCENARIOS.get(scenario_id, {}).get("name", scenario_id),
        "el_nino_oni": el_nino_oni if el_nino_oni is not None else SCENARIOS.get(scenario_id, {}).get("oni", 2.0),
        "pid": results["pid"],
        "mpc": results["mpc"],
        "comparison": {
            "winner": "MPC 模型预测控制" if mpc_sum["overall_score"] >= pid_sum["overall_score"] else "规则 + PID 控制",
            "score_diff": round(mpc_sum["overall_score"] - pid_sum["overall_score"], 1),
            "cost_saved_yuan": cost_saved,
            "cost_saved_pct": cost_saved_pct,
            "shed_reduced_kwh": shed_reduced,
            "freq_improvement_hz": round(pid_sum["max_freq_dev_hz"] - mpc_sum["max_freq_dev_hz"], 3),
        },
    }
