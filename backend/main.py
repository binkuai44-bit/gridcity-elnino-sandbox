"""
FastAPI 后端服务入口：
- 主页 (/)：2.5D 上帝视角城市微电网沙盒 (Cities: Skylines 电力规划风)
- 实验室 (/scada)：经典 SCADA 单母线 PID vs MPC 24h 对抗实验室
"""

from pathlib import Path
import sys
from typing import Any, Dict, Optional
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .weather import SCENARIOS
from .simulator import SandboxSession, run_benchmark_pk
from .city_grid import CityGridSandbox

if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    # PyInstaller 单文件解包后的只读资源目录
    RESOURCE_DIR = Path(sys._MEIPASS)
else:
    RESOURCE_DIR = Path(__file__).resolve().parent.parent

FRONTEND_DIR = RESOURCE_DIR / "frontend"

app = FastAPI(
    title="El Niño Microgrid / VPP Sandbox",
    description="厄尔尼诺极端天气下的 2.5D 上帝视角城市微电网沙盒与 SCADA 控制实验室",
    version="2.0.0",
)

# 托管前端静态文件（CSS / JS）
app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

# 双引擎实例
session = SandboxSession()
city_sandbox = CityGridSandbox()


# ==================== 页面路由 ====================
@app.get("/")
def serve_city_sandbox():
    """主页：2.5D 上帝视角城市微电网沙盒。"""
    return FileResponse(str(FRONTEND_DIR / "city.html"))


@app.get("/scada")
def serve_scada_lab():
    """经典 SCADA 频率与 PID vs MPC 24h 对比实验室。"""
    return FileResponse(str(FRONTEND_DIR / "index.html"))


@app.get("/model-demo")
def serve_model_demo():
    """3D 设施精模三风格对比展厅 (A/B/C)。"""
    return FileResponse(str(FRONTEND_DIR / "model_demo.html"))


# ==================== 2.5D 城市微电网沙盒 API ====================
class CityStepReq(BaseModel):
    n_steps: int = 1


class CityBuildReq(BaseModel):
    x: int
    y: int
    btype: str


class CityDemolishReq(BaseModel):
    x: int
    y: int


class CityLineAddReq(BaseModel):
    u: str
    v: str


class CityLineRemoveReq(BaseModel):
    line_id: str


class CityLineActionReq(BaseModel):
    line_id: str
    action: str = "repair"  # "repair" | "upgrade"


class CityPresetReq(BaseModel):
    preset: str = "default"  # "default" | "clear" | "reset_time"


class CityConfigReq(BaseModel):
    season: Optional[str] = None          # "spring" | "summer" | "autumn" | "winter"
    hydro_regime: Optional[str] = None    # "auto" | "wet" | "normal" | "dry"
    op_mode: Optional[str] = None         # "normal" | "max_mode" | "min_mode"
    oni: Optional[float] = None
    controller_mode: Optional[str] = None


class CityNodeControlReq(BaseModel):
    node_id: str
    unit_role: Optional[str] = None       # "baseload" | "peaking" | "manual"
    manual_p: Optional[bool] = None
    p_set_kw: Optional[float] = None
    q_set_kvar: Optional[float] = None
    tap_steps: Optional[int] = None
    oltc_tap: Optional[float] = None


class CityDisasterReq(BaseModel):
    kind: str  # "cloud" | "heat" | "wind_lull" | "line_fault"


class CityTerrainReq(BaseModel):
    preset: Optional[str] = None      # "canyon_hydro" | "ridge_wind" | "plateau_solar"
    seed: Optional[int] = None
    map_size_id: Optional[str] = None # "small" | "medium" | "large"
    auto_populate: bool = True


class CitySaveReq(BaseModel):
    name: str = "我的电网布局"


class CityImportReq(BaseModel):
    blueprint: Dict[str, Any]
    save_to_disk: bool = True


@app.post("/api/city/terrain")
def switch_city_terrain(req: CityTerrainReq):
    return city_sandbox.generate_new_terrain(
        preset=req.preset,
        seed=req.seed,
        map_size_id=req.map_size_id,
        auto_populate=req.auto_populate,
    )


@app.get("/api/city/saves")
def list_city_saves():
    return {"saves": city_sandbox.list_saves()}


@app.post("/api/city/saves")
def create_city_save(req: CitySaveReq):
    return city_sandbox.save_to_disk(req.name)


@app.post("/api/city/saves/{save_id}/load")
def load_city_save(save_id: str):
    return city_sandbox.load_from_disk(save_id)


@app.get("/api/city/saves/{save_id}/export")
def export_city_save(save_id: str):
    bp = city_sandbox.get_save_blueprint(save_id)
    if bp is None:
        raise HTTPException(status_code=404, detail="存档不存在")
    return JSONResponse(
        content=bp,
        headers={"Content-Disposition": f'attachment; filename="{save_id}.json"'},
    )


@app.delete("/api/city/saves/{save_id}")
def delete_city_save(save_id: str):
    return city_sandbox.delete_save(save_id)


@app.post("/api/city/saves/import")
def import_city_save(req: CityImportReq):
    return city_sandbox.import_blueprint_and_save(req.blueprint, save_to_disk=req.save_to_disk)


@app.get("/api/city/state")
def get_city_state():
    return city_sandbox.get_state()


@app.post("/api/city/step")
def step_city(req: CityStepReq):
    return city_sandbox.advance(req.n_steps)


@app.post("/api/city/build")
def build_city_node(req: CityBuildReq):
    return city_sandbox.place_building(req.x, req.y, req.btype)


@app.post("/api/city/demolish")
def demolish_city_node(req: CityDemolishReq):
    return city_sandbox.remove_at(req.x, req.y)


@app.post("/api/city/line/add")
def add_city_line(req: CityLineAddReq):
    return city_sandbox.add_line(req.u, req.v)


@app.post("/api/city/line/remove")
def remove_city_line(req: CityLineRemoveReq):
    return city_sandbox.remove_line(req.line_id)


@app.post("/api/city/line/action")
def act_city_line(req: CityLineActionReq):
    return city_sandbox.repair_or_upgrade_line(req.line_id, req.action)


@app.post("/api/city/preset")
def apply_city_preset(req: CityPresetReq):
    if req.preset == "clear":
        return city_sandbox.clear_power_assets()
    if req.preset == "reset_time":
        return city_sandbox.reset_simulation_only()
    return city_sandbox.load_default_city()


@app.post("/api/city/config")
def update_city_config(req: CityConfigReq):
    return city_sandbox.set_season_and_mode(
        season=req.season,
        hydro_regime=req.hydro_regime,
        op_mode=req.op_mode,
        oni=req.oni,
        controller_mode=req.controller_mode,
    )


@app.post("/api/city/node/control")
def control_city_node(req: CityNodeControlReq):
    return city_sandbox.update_node_control(
        node_id=req.node_id,
        unit_role=req.unit_role,
        manual_p=req.manual_p,
        p_set_kw=req.p_set_kw,
        q_set_kvar=req.q_set_kvar,
        tap_steps=req.tap_steps,
        oltc_tap=req.oltc_tap,
    )


@app.post("/api/city/disaster")
def trigger_city_disaster(req: CityDisasterReq):
    return city_sandbox.trigger_disaster(req.kind)


# ==================== 经典 SCADA 实验室 API ====================
class ResetRequest(BaseModel):
    scenario_id: Optional[str] = None
    controller_mode: Optional[str] = None
    el_nino_oni: Optional[float] = None


class StepRequest(BaseModel):
    n_steps: int = 1


class ControllerRequest(BaseModel):
    mode: str


class ManualCommandRequest(BaseModel):
    gt_target_kw: float
    bess_target_kw: float
    dr_target_kw: float


class InjectRequest(BaseModel):
    event_type: str
    duration_steps: int = 12


class PKRequest(BaseModel):
    scenario_id: Optional[str] = None
    el_nino_oni: Optional[float] = None


@app.get("/api/scenarios")
def list_scenarios():
    return {"scenarios": list(SCENARIOS.values())}


@app.get("/api/state")
def get_state():
    return session.get_snapshot()


@app.post("/api/reset")
def reset_simulation(req: ResetRequest):
    return session.reset(
        scenario_id=req.scenario_id,
        controller_mode=req.controller_mode,
        el_nino_oni=req.el_nino_oni,
    )


@app.post("/api/step")
def step_simulation(req: StepRequest):
    return session.advance(n_steps=req.n_steps)


@app.post("/api/controller")
def switch_controller(req: ControllerRequest):
    return session.set_controller(req.mode)


@app.post("/api/manual")
def update_manual_command(req: ManualCommandRequest):
    session.set_manual_command(
        gt_target_kw=req.gt_target_kw,
        bess_target_kw=req.bess_target_kw,
        dr_target_kw=req.dr_target_kw,
    )
    return {"ok": True, "manual_cmd": session.manual_cmd}


@app.post("/api/inject")
def inject_disturbance(req: InjectRequest):
    return session.inject_event(req.event_type, duration_steps=req.duration_steps)


@app.post("/api/pk")
def benchmark_pk(req: PKRequest):
    sc_id = req.scenario_id or session.scenario_id
    oni = req.el_nino_oni if req.el_nino_oni is not None else session.el_nino_oni
    return run_benchmark_pk(scenario_id=sc_id, el_nino_oni=oni, config=session.cfg)
