/**
 * 厄尔尼诺微电网驾驶舱主控制器（一屏锁定 · 分层交互版）
 */

const appState = {
  scenarios: [],
  scenarioId: "el_nino_composite",
  elNinoOni: 2.4,
  controllerMode: "mpc",
  totalSteps: 288,
  history: [],
  playing: false,
  speedLevel: 2,
  stepBusy: false,
  timerId: null,
  activeInjections: {},
  lastPK: null,
  focusedPane: null, // null | "topology" | "freq" | "power"
  logCount: 0,
};

let topology = null;

async function apiGet(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function redrawMainCharts() {
  ScadaCharts.renderFrequencyChart(
    document.getElementById("chart-freq"),
    appState.history,
    appState.totalSteps
  );
  ScadaCharts.renderPowerChart(
    document.getElementById("chart-power"),
    appState.history,
    appState.totalSteps
  );
}

function renderScenarioSelect() {
  const sel = document.getElementById("scenario-select");
  sel.innerHTML = appState.scenarios
    .map((sc) => `<option value="${sc.id}">${sc.name}</option>`)
    .join("");
  sel.value = appState.scenarioId;
  updateScenarioMetaUI();
}

function updateScenarioMetaUI() {
  const sc = appState.scenarios.find((s) => s.id === appState.scenarioId);
  if (!sc) return;
  document.getElementById("pill-scenario-name").textContent = sc.name.replace("（推荐）", "");
  document.getElementById("pill-oni").textContent = `ONI +${appState.elNinoOni.toFixed(1)}℃`;
  document.getElementById("scenario-desc").textContent = sc.description;
  document.getElementById("scenario-badge").textContent = sc.badge;
  document.getElementById("oni-slider").value = appState.elNinoOni.toFixed(1);
  document.getElementById("oni-val").textContent = `+${appState.elNinoOni.toFixed(1)} ℃`;

  const evWrap = document.getElementById("scenario-events-list");
  evWrap.innerHTML = (sc.events || [])
    .map((ev) => {
      const hh = String(Math.floor(ev.hour)).padStart(2, "0");
      const mm = String(Math.round((ev.hour % 1) * 60)).padStart(2, "0");
      return `<span class="event-chip">${hh}:${mm} ${ev.label}</span>`;
    })
    .join("");
}

function updateModeUI() {
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === appState.controllerMode);
  });

  const isManual = appState.controllerMode === "manual";
  const consoleEl = document.getElementById("dispatch-console");
  const stateTag = document.getElementById("control-state-tag");
  const hint = document.getElementById("console-hint");

  consoleEl.classList.toggle("manual-active", isManual);

  if (isManual) {
    stateTag.textContent = "人工接管";
    stateTag.className = "tag tag-amber";
    hint.textContent = "⚡ 操作员已接管：拖动滑块实时平衡 50Hz！";
  } else if (appState.controllerMode === "mpc") {
    stateTag.textContent = "MPC 托管";
    stateTag.className = "tag tag-cyan";
    hint.textContent = "MPC 自动托管中 · 拖动任一滑块即切手动接管";
  } else {
    stateTag.textContent = "PID 托管";
    stateTag.className = "tag tag-cyan";
    hint.textContent = "规则+PID 托管中 · 拖动任一滑块即切手动接管";
  }
}

function syncSlidersFromFrame(frame) {
  if (!frame || appState.controllerMode === "manual") return;
  document.getElementById("manual-gt").value = Math.round(frame.gt_kw);
  document.getElementById("manual-gt-val").textContent = `${frame.gt_kw.toFixed(0)} kW`;

  document.getElementById("manual-bess").value = Math.round(frame.bess_kw);
  const bSign = frame.bess_kw > 0 ? "+" : "";
  document.getElementById("manual-bess-val").textContent = `${bSign}${frame.bess_kw.toFixed(0)} kW`;

  document.getElementById("manual-dr").value = Math.round(frame.dr_kw);
  document.getElementById("manual-dr-val").textContent = `${frame.dr_kw.toFixed(0)} kW`;
}

function updateInjectionChips() {
  const inj = appState.activeInjections || {};
  document.querySelectorAll(".inj-chip").forEach((btn) => {
    const key = btn.dataset.event;
    const rem = inj[key] || 0;
    btn.classList.toggle("active", rem > 0);
    btn.querySelector(".ic-rem").textContent = rem > 0 ? `${rem * 5}m` : "";
  });
}

function appendLog(frame) {
  appState.logCount += 1;
  document.getElementById("log-count").textContent = `(${appState.logCount})`;

  const statusTag = frame.status === "CRITICAL" ? "事故告警" : frame.status === "WARNING" ? "运行预警" : "正常调度";
  const extra = frame.shed_kw > 2 ? ` | 🚨 切负荷 ${frame.shed_kw.toFixed(0)}kW` : "";
  const summaryLine = `[${frame.time_str}] ${statusTag} · ${frame.controller_note}${extra} (f=${frame.frequency_hz.toFixed(2)}Hz, SOC=${(frame.bess_soc * 100).toFixed(0)}%)`;

  const latestLineEl = document.getElementById("latest-log-line");
  latestLineEl.textContent = summaryLine;
  latestLineEl.style.color =
    frame.status === "CRITICAL" ? "#fca5a5" : frame.status === "WARNING" ? "#fcd34d" : "#cbd5e1";

  const feed = document.getElementById("log-feed");
  const row = document.createElement("div");
  row.className = "log-row";
  row.innerHTML = `
    <span class="log-time">[${frame.time_str}]</span>
    <span class="log-status ${frame.status}">${statusTag}</span>
    <span class="log-msg">${frame.controller_note}${extra} (f=${frame.frequency_hz.toFixed(2)}Hz, SOC=${(frame.bess_soc * 100).toFixed(0)}%)</span>
  `;
  feed.prepend(row);
  while (feed.children.length > 80) {
    feed.removeChild(feed.lastChild);
  }
}

function renderDashboard(latest, summary) {
  if (latest) {
    document.getElementById("sim-clock").textContent = latest.time_str;
    const pct = ((latest.step + 1) / appState.totalSteps) * 100;
    document.getElementById("sim-progress").style.width = `${Math.min(100, pct).toFixed(1)}%`;

    const freqHero = document.getElementById("freq-hero");
    freqHero.classList.remove("warning", "critical");
    if (latest.status === "CRITICAL") freqHero.classList.add("critical");
    else if (latest.status === "WARNING") freqHero.classList.add("warning");

    document.getElementById("freq-value").textContent = latest.frequency_hz.toFixed(2);
    document.getElementById("inertia-val").textContent = `H=${latest.h_eff_s.toFixed(2)}s`;

    const pill = document.getElementById("status-pill");
    const statusText = document.getElementById("status-text");
    pill.className = `status-pill ${latest.status.toLowerCase()}`;
    statusText.textContent =
      latest.status === "CRITICAL" ? "事故告警" : latest.status === "WARNING" ? "频率预警" : "运行正常";

    // 单行遥测气象
    document.getElementById("w-temp").textContent = `${latest.temperature_c.toFixed(1)}℃`;
    document.getElementById("w-irr").textContent = `${latest.irradiance_wm2.toFixed(0)} W/m²`;
    document.getElementById("w-wind").textContent = `${latest.wind_speed_ms.toFixed(1)} m/s`;
    document.getElementById("w-cloud").textContent = `${(latest.cloud_cover * 100).toFixed(0)}%`;
    document.getElementById("tou-price").textContent = `¥${latest.tou_price.toFixed(2)}`;
    document.getElementById("net-load-chip").textContent = `${latest.net_load_kw.toFixed(0)} kW`;
    document.getElementById("console-soc-readout").textContent = `SOC ${(latest.bess_soc * 100).toFixed(1)}%`;

    const banner = document.getElementById("event-banner");
    if (latest.event_tag) {
      banner.textContent = latest.event_tag;
      banner.classList.toggle(
        "alert",
        latest.event_tag.includes("极端") || latest.event_tag.includes("注入") || latest.event_tag.includes("暴跌")
      );
    } else {
      banner.textContent = "气象平稳监测中，可随时点底部按钮注入极端灾害。";
      banner.classList.remove("alert");
    }

    syncSlidersFromFrame(latest);
    topology.update(latest, appState.activeInjections);
  } else {
    document.getElementById("sim-clock").textContent = "00:00";
    document.getElementById("sim-progress").style.width = "0%";
    document.getElementById("freq-value").textContent = "50.00";
    document.getElementById("freq-hero").className = "freq-compact";
    document.getElementById("status-pill").className = "status-pill normal";
    document.getElementById("status-text").textContent = "就绪";
    document.getElementById("console-soc-readout").textContent = "SOC 50.0%";
  }

  if (summary) {
    document.getElementById("kpi-cost").textContent = `¥${summary.total_cost_yuan.toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`;
    document.getElementById("kpi-shed").textContent = `${summary.total_shed_kwh.toFixed(1)} kWh`;
    document.getElementById("kpi-shed-card").classList.toggle("danger-card", summary.total_shed_kwh > 1.0);
    document.getElementById("kpi-fdev").textContent = `±${summary.max_freq_dev_hz.toFixed(3)} Hz`;
    document.getElementById("kpi-ren").textContent = `${summary.renewable_utilization_pct.toFixed(1)}%`;
    document.getElementById("kpi-curtail-sub").textContent = `弃风弃光 ${summary.total_curtail_kwh.toFixed(1)}kWh`;
    document.getElementById("kpi-score").textContent = summary.overall_score.toFixed(1);
  }

  redrawMainCharts();
  updateInjectionChips();
}

function setPlaying(flag) {
  appState.playing = flag;
  const btn = document.getElementById("btn-play");
  btn.textContent = flag ? "⏸ 暂停" : "▶ 开始";
  btn.classList.toggle("playing", flag);

  if (appState.timerId) {
    clearInterval(appState.timerId);
    appState.timerId = null;
  }

  if (flag) {
    const intervalMs = appState.speedLevel === 5 ? 95 : appState.speedLevel === 2 ? 220 : 480;
    appState.timerId = setInterval(() => {
      if (!appState.stepBusy) {
        runStep(appState.speedLevel === 5 ? 2 : 1);
      }
    }, intervalMs);
  }
}

async function runStep(nSteps = 1) {
  if (appState.stepBusy) return;
  appState.stepBusy = true;
  try {
    const data = await apiPost("/api/step", { n_steps: nSteps });
    if (data.frames && data.frames.length > 0) {
      data.frames.forEach((f) => {
        appState.history.push(f);
        appendLog(f);
      });
    }
    appState.activeInjections = data.active_injections || {};
    renderDashboard(data.latest, data.summary);

    if (data.done) {
      setPlaying(false);
      const banner = document.getElementById("event-banner");
      banner.textContent = `✅ 24小时挑战完成！综合评分 ${data.summary.overall_score} 分，点击右上角「⚔ PK」查看全场对比。`;
      banner.classList.remove("alert");
    }
  } catch (err) {
    console.error("Step error:", err);
    setPlaying(false);
  } finally {
    appState.stepBusy = false;
  }
}

async function resetSession(opts = {}) {
  setPlaying(false);
  const snap = await apiPost("/api/reset", {
    scenario_id: opts.scenarioId ?? appState.scenarioId,
    controller_mode: opts.controllerMode ?? appState.controllerMode,
    el_nino_oni: opts.elNinoOni,
  });
  appState.logCount = 0;
  document.getElementById("log-count").textContent = "(0)";
  document.getElementById("log-feed").innerHTML = "";
  document.getElementById("latest-log-line").textContent = "[00:00] 仿真已重置，等待启动...";
  document.getElementById("latest-log-line").style.color = "#cbd5e1";
  applySnapshot(snap);
}

function applySnapshot(snap) {
  appState.scenarioId = snap.scenario_id;
  appState.elNinoOni = snap.el_nino_oni;
  appState.controllerMode = snap.controller_mode;
  appState.totalSteps = snap.total_steps || 288;
  appState.history = snap.history || [];
  appState.activeInjections = snap.active_injections || {};

  if (snap.manual_cmd && appState.controllerMode === "manual") {
    document.getElementById("manual-gt").value = snap.manual_cmd.gt_target_kw;
    document.getElementById("manual-gt-val").textContent = `${snap.manual_cmd.gt_target_kw.toFixed(0)} kW`;
    document.getElementById("manual-bess").value = snap.manual_cmd.bess_target_kw;
    document.getElementById("manual-bess-val").textContent = `${snap.manual_cmd.bess_target_kw.toFixed(0)} kW`;
    document.getElementById("manual-dr").value = snap.manual_cmd.dr_target_kw;
    document.getElementById("manual-dr-val").textContent = `${snap.manual_cmd.dr_target_kw.toFixed(0)} kW`;
  }

  updateScenarioMetaUI();
  updateModeUI();
  renderDashboard(snap.latest, snap.summary);
}

async function handleSliderInput() {
  const gt = parseFloat(document.getElementById("manual-gt").value);
  const bess = parseFloat(document.getElementById("manual-bess").value);
  const dr = parseFloat(document.getElementById("manual-dr").value);

  document.getElementById("manual-gt-val").textContent = `${gt.toFixed(0)} kW`;
  document.getElementById("manual-bess-val").textContent = `${bess >= 0 ? "+" : ""}${bess.toFixed(0)} kW`;
  document.getElementById("manual-dr-val").textContent = `${dr.toFixed(0)} kW`;

  // 若当前为自动托管模式，拖动滑块自动无缝切换至人工接管模式！
  if (appState.controllerMode !== "manual") {
    appState.controllerMode = "manual";
    updateModeUI();
    await apiPost("/api/controller", { mode: "manual" });
  }

  await apiPost("/api/manual", {
    gt_target_kw: gt,
    bess_target_kw: bess,
    dr_target_kw: dr,
  });
}

function toggleFocusPane(target) {
  const main = document.getElementById("cockpit-main");
  appState.focusedPane = appState.focusedPane === target ? null : target;
  const focused = appState.focusedPane;

  main.classList.toggle("focus-mode", focused !== null);
  const topo = document.querySelector('[data-pane="topology"]');
  const chartsCol = document.querySelector(".charts-column");
  const freqPane = document.querySelector('[data-pane="freq"]');
  const powerPane = document.querySelector('[data-pane="power"]');
  const ctrlPane = document.querySelector('[data-pane="control"]');

  [topo, chartsCol, freqPane, powerPane, ctrlPane].forEach((el) => el.classList.remove("pane-hidden"));

  if (focused === "topology") {
    chartsCol.classList.add("pane-hidden");
    ctrlPane.classList.add("pane-hidden");
  } else if (focused === "freq") {
    topo.classList.add("pane-hidden");
    powerPane.classList.add("pane-hidden");
    ctrlPane.classList.add("pane-hidden");
  } else if (focused === "power") {
    topo.classList.add("pane-hidden");
    freqPane.classList.add("pane-hidden");
    ctrlPane.classList.add("pane-hidden");
  }

  document.querySelectorAll(".focus-btn").forEach((btn) => {
    const isThis = btn.dataset.target === focused;
    btn.classList.toggle("active", isThis);
    btn.textContent = isThis ? "⤡" : "⤢";
  });

  requestAnimationFrame(redrawMainCharts);
}

async function openPKBenchmark() {
  setPlaying(false);
  closePopovers();
  const modal = document.getElementById("pk-modal");
  const loading = document.getElementById("pk-loading");
  const content = document.getElementById("pk-content");

  modal.classList.remove("hidden");
  loading.classList.remove("hidden");
  content.classList.add("hidden");
  document.getElementById("pk-subtitle").textContent =
    `剧本：${appState.scenarios.find((s) => s.id === appState.scenarioId)?.name || appState.scenarioId} | ONI +${appState.elNinoOni.toFixed(1)}℃`;

  try {
    const pk = await apiPost("/api/pk", {
      scenario_id: appState.scenarioId,
      el_nino_oni: appState.elNinoOni,
    });
    appState.lastPK = pk;

    const pidS = pk.pid.summary;
    const mpcS = pk.mpc.summary;
    const cmp = pk.comparison;

    document.getElementById("pk-winner").textContent =
      `🏆 ${cmp.winner}（领先 +${Math.abs(cmp.score_diff).toFixed(1)} 分）`;
    document.getElementById("pk-cost-saved").textContent =
      `¥ ${cmp.cost_saved_yuan.toFixed(1)} (${cmp.cost_saved_pct >= 0 ? "-" : "+"}${Math.abs(cmp.cost_saved_pct)}%)`;
    document.getElementById("pk-shed-saved").textContent = `${cmp.shed_reduced_kwh.toFixed(1)} kWh`;
    document.getElementById("pk-freq-saved").textContent =
      `${cmp.freq_improvement_hz >= 0 ? "降低 " : "增加 "}${Math.abs(cmp.freq_improvement_hz).toFixed(3)} Hz`;

    const rows = [
      ["综合评分 (满分 100)", `${pidS.overall_score.toFixed(1)} 分`, `${mpcS.overall_score.toFixed(1)} 分`, mpcS.overall_score >= pidS.overall_score],
      ["全天总运行成本", `¥ ${pidS.total_cost_yuan.toFixed(1)}`, `¥ ${mpcS.total_cost_yuan.toFixed(1)}`, mpcS.total_cost_yuan <= pidS.total_cost_yuan],
      ["失负荷 / 拉闸停电电量", `${pidS.total_shed_kwh.toFixed(1)} kWh`, `${mpcS.total_shed_kwh.toFixed(1)} kWh`, mpcS.total_shed_kwh <= pidS.total_shed_kwh],
      ["最大频率偏差 |Δf|_max", `±${pidS.max_freq_dev_hz.toFixed(3)} Hz`, `±${mpcS.max_freq_dev_hz.toFixed(3)} Hz`, mpcS.max_freq_dev_hz <= pidS.max_freq_dev_hz],
      ["事故红线触发次数", `${pidS.trip_events} 次`, `${mpcS.trip_events} 次`, mpcS.trip_events <= pidS.trip_events],
      ["新能源消纳率", `${pidS.renewable_utilization_pct.toFixed(1)}%`, `${mpcS.renewable_utilization_pct.toFixed(1)}%`, mpcS.renewable_utilization_pct >= pidS.renewable_utilization_pct],
      ["柔性空调需求侧响应 (DR)", `${pidS.total_dr_kwh.toFixed(1)} kWh`, `${mpcS.total_dr_kwh.toFixed(1)} kWh`, true],
      ["24h 结束剩余储能 SOC", `${pidS.final_soc_pct.toFixed(1)}%`, `${mpcS.final_soc_pct.toFixed(1)}%`, mpcS.final_soc_pct >= pidS.final_soc_pct],
    ];

    document.getElementById("pk-tbody").innerHTML = rows
      .map(([name, pidVal, mpcVal, mpcBetter]) => `
        <tr>
          <td>${name}</td>
          <td class="mono ${!mpcBetter ? "win-cell" : ""}">${pidVal}</td>
          <td class="mono ${mpcBetter ? "win-cell" : "lose-cell"}">${mpcVal}</td>
        </tr>
      `)
      .join("");

    loading.classList.add("hidden");
    content.classList.remove("hidden");

    requestAnimationFrame(() => {
      ScadaCharts.renderPKFreqChart(document.getElementById("pk-chart-freq"), pk.pid.series, pk.mpc.series);
      ScadaCharts.renderPKSocChart(document.getElementById("pk-chart-soc"), pk.pid.series, pk.mpc.series);
    });
  } catch (err) {
    loading.innerHTML = `<p style="color:#fca5a5">PK 计算失败：${err.message}</p>`;
  }
}

function closePopovers() {
  document.getElementById("scenario-popover").classList.add("hidden");
  document.getElementById("btn-scenario-drawer").classList.remove("open");
}

function bindEvents() {
  // 剧本配置浮层开关
  const scBtn = document.getElementById("btn-scenario-drawer");
  const scPop = document.getElementById("scenario-popover");
  scBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = scPop.classList.toggle("hidden");
    scBtn.classList.toggle("open", !isHidden);
  });
  document.getElementById("btn-close-popover").addEventListener("click", closePopovers);
  scPop.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", closePopovers);

  // 日志抽屉开关
  const logDrawer = document.getElementById("log-drawer");
  document.getElementById("btn-toggle-log").addEventListener("click", () => {
    logDrawer.classList.toggle("hidden");
  });
  document.getElementById("btn-close-log").addEventListener("click", () => {
    logDrawer.classList.add("hidden");
  });

  // Esc 快捷键关闭浮层/弹窗/放大态
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closePopovers();
      logDrawer.classList.add("hidden");
      document.getElementById("pk-modal").classList.add("hidden");
      if (appState.focusedPane) toggleFocusPane(appState.focusedPane);
    }
  });

  // 聚焦放大按钮
  document.querySelectorAll(".focus-btn").forEach((btn) => {
    btn.addEventListener("click", () => toggleFocusPane(btn.dataset.target));
  });

  // 播放 / 单步 / 倍速 / 重置 / PK
  document.getElementById("btn-play").addEventListener("click", () => {
    if (appState.history.length >= appState.totalSteps) {
      resetSession().then(() => setPlaying(true));
    } else {
      setPlaying(!appState.playing);
    }
  });
  document.getElementById("btn-step").addEventListener("click", () => {
    setPlaying(false);
    runStep(1);
  });
  document.getElementById("btn-speed").addEventListener("click", (e) => {
    const order = [1, 2, 5];
    appState.speedLevel = order[(order.indexOf(appState.speedLevel) + 1) % order.length];
    e.target.textContent = `${appState.speedLevel}x`;
    if (appState.playing) setPlaying(true);
  });
  document.getElementById("btn-reset").addEventListener("click", () => {
    resetSession({ elNinoOni: appState.elNinoOni });
  });
  document.getElementById("btn-pk").addEventListener("click", openPKBenchmark);
  document.getElementById("pk-close").addEventListener("click", () => {
    document.getElementById("pk-modal").classList.add("hidden");
  });

  // 剧本与 ONI 调节
  document.getElementById("scenario-select").addEventListener("change", (e) => {
    const newId = e.target.value;
    const sc = appState.scenarios.find((s) => s.id === newId);
    appState.scenarioId = newId;
    appState.elNinoOni = sc ? sc.oni : 2.0;
    resetSession({ scenarioId: newId, elNinoOni: appState.elNinoOni });
  });

  const oniSlider = document.getElementById("oni-slider");
  oniSlider.addEventListener("input", (e) => {
    appState.elNinoOni = parseFloat(e.target.value);
    document.getElementById("oni-val").textContent = `+${appState.elNinoOni.toFixed(1)} ℃`;
    document.getElementById("pill-oni").textContent = `ONI +${appState.elNinoOni.toFixed(1)}℃`;
  });
  oniSlider.addEventListener("change", () => {
    resetSession({ elNinoOni: appState.elNinoOni });
  });

  // 控制器模式切换
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.mode;
      const snap = await apiPost("/api/controller", { mode });
      applySnapshot(snap);
    });
  });

  // 实时操控滑块（拖动自动接管）
  ["manual-gt", "manual-bess", "manual-dr"].forEach((id) => {
    document.getElementById(id).addEventListener("input", handleSliderInput);
  });

  // 底部灾害注入快捷键
  document.querySelectorAll(".inj-chip").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ev = btn.dataset.event;
      const snap = await apiPost("/api/inject", { event_type: ev, duration_steps: 12 });
      appState.activeInjections = snap.active_injections || {};
      updateInjectionChips();
    });
  });

  // 监听 Canvas 容器尺寸变化，确保任意分辨率/聚焦切换都高清无拉伸
  const ro = new ResizeObserver(() => redrawMainCharts());
  document.querySelectorAll(".canvas-holder").forEach((el) => ro.observe(el));

  window.addEventListener("resize", () => {
    redrawMainCharts();
    if (appState.lastPK && !document.getElementById("pk-modal").classList.contains("hidden")) {
      ScadaCharts.renderPKFreqChart(document.getElementById("pk-chart-freq"), appState.lastPK.pid.series, appState.lastPK.mpc.series);
      ScadaCharts.renderPKSocChart(document.getElementById("pk-chart-soc"), appState.lastPK.pid.series, appState.lastPK.mpc.series);
    }
  });
}

async function init() {
  topology = new MicrogridTopology("topology-container");
  bindEvents();
  const [scData, snap] = await Promise.all([
    apiGet("/api/scenarios"),
    apiGet("/api/state"),
  ]);
  appState.scenarios = scData.scenarios || [];
  applySnapshot(snap);
  renderScenarioSelect();
}

window.addEventListener("DOMContentLoaded", init);
