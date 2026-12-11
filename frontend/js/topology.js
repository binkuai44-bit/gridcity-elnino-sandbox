/**
 * 动态微电网 SVG 潮流拓扑图渲染器
 *
 * 实时展示：
 * - 光伏 (PV)、风电 (Wind)、燃气轮机 (GT)、储能 (BESS)、负荷中心 (Load + DR)
 * - 中央 50Hz 交流母线状态环（正常蓝绿 / 预警琥珀 / 事故红闪）
 * - 连线虚线动画的方向与流动速度随实时功率 (kW) 动态变化！
 */

class MicrogridTopology {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.renderBaseSVG();
  }

  renderBaseSVG() {
    this.container.innerHTML = `
      <svg id="grid-svg" viewBox="0 0 540 420" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="glow-cyan" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="4" result="blur"/>
            <feMerge>
              <feMergeNode in="blur"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
          <filter id="glow-red" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="5" result="blur"/>
            <feMerge>
              <feMergeNode in="blur"/>
              <feMergeNode in="SourceGraphic"/>
            </feMerge>
          </filter>
        </defs>

        <!-- 背景细网格 -->
        <g stroke="rgba(148,163,184,0.06)" stroke-width="1">
          <line x1="0" y1="70" x2="540" y2="70"/>
          <line x1="0" y1="140" x2="540" y2="140"/>
          <line x1="0" y1="210" x2="540" y2="210"/>
          <line x1="0" y1="280" x2="540" y2="280"/>
          <line x1="0" y1="350" x2="540" y2="350"/>
          <line x1="90" y1="0" x2="90" y2="420"/>
          <line x1="180" y1="0" x2="180" y2="420"/>
          <line x1="270" y1="0" x2="270" y2="420"/>
          <line x1="360" y1="0" x2="360" y2="420"/>
          <line x1="450" y1="0" x2="450" y2="420"/>
        </g>

        <!-- 功率潮流底轨线 -->
        <g stroke="rgba(148,163,184,0.18)" stroke-width="4" fill="none" stroke-linecap="round">
          <path d="M 105 90 L 210 175"/>   <!-- PV -> Bus -->
          <path d="M 435 90 L 330 175"/>   <!-- Wind -> Bus -->
          <path d="M 105 330 L 210 245"/>  <!-- GT -> Bus -->
          <path d="M 270 355 L 270 265"/>  <!-- BESS <-> Bus -->
          <path d="M 330 245 L 435 330"/>  <!-- Bus -> Load -->
        </g>

        <!-- 动态流动功率线 -->
        <path id="flow-pv" class="flow-line" d="M 105 90 L 210 175" stroke="#facc15" stroke-width="3.5"/>
        <path id="flow-wind" class="flow-line" d="M 435 90 L 330 175" stroke="#38bdf8" stroke-width="3.5"/>
        <path id="flow-gt" class="flow-line" d="M 105 330 L 210 245" stroke="#fb923c" stroke-width="3.5"/>
        <path id="flow-bess" class="flow-line" d="M 270 355 L 270 265" stroke="#34d399" stroke-width="3.5"/>
        <path id="flow-load" class="flow-line" d="M 330 245 L 435 330" stroke="#e2e8f0" stroke-width="3.5"/>

        <!-- 中央 AC 50Hz 交流母线节点 -->
        <g id="node-bus" transform="translate(270, 210)">
          <circle id="bus-ring" r="56" fill="#091428" stroke="#22d3ee" stroke-width="3" filter="url(#glow-cyan)"/>
          <circle r="46" fill="none" stroke="rgba(34,211,238,0.28)" stroke-width="1" stroke-dasharray="4 4"/>
          <text y="-16" text-anchor="middle" fill="#94a3b8" font-size="10" font-weight="600">AC 交流母线</text>
          <text id="topo-freq" y="8" text-anchor="middle" fill="#34d399" font-size="19" font-weight="800" font-family="Consolas,monospace">50.00 Hz</text>
          <text id="topo-bus-sub" y="26" text-anchor="middle" fill="#bae6fd" font-size="10">系统惯量 H=3.8s</text>
        </g>

        <!-- 节点 1: 光伏电站 PV (左上) -->
        <g transform="translate(95, 76)">
          <rect x="-74" y="-44" width="148" height="86" rx="12" fill="#0f1b33" stroke="#facc15" stroke-opacity="0.55" stroke-width="1.5"/>
          <text x="-58" y="-20" fill="#facc15" font-size="15">☀</text>
          <text x="-38" y="-20" fill="#f8fafc" font-size="12" font-weight="700">光伏电站 PV</text>
          <text id="topo-pv-val" x="0" y="6" text-anchor="middle" fill="#fde047" font-size="17" font-weight="800" font-family="Consolas,monospace">0 kW</text>
          <text id="topo-pv-sub" x="0" y="25" text-anchor="middle" fill="#94a3b8" font-size="10">装机 600 kW</text>
        </g>

        <!-- 节点 2: 风力发电 Wind (右上) -->
        <g transform="translate(445, 76)">
          <rect x="-74" y="-44" width="148" height="86" rx="12" fill="#0f1b33" stroke="#38bdf8" stroke-opacity="0.55" stroke-width="1.5"/>
          <g id="wind-rotor" transform="translate(-52, -24)">
            <circle r="3" fill="#38bdf8"/>
            <line x1="0" y1="0" x2="0" y2="-10" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
            <line x1="0" y1="0" x2="9" y2="5" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
            <line x1="0" y1="0" x2="-9" y2="5" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
          </g>
          <text x="-34" y="-20" fill="#f8fafc" font-size="12" font-weight="700">风力发电 Wind</text>
          <text id="topo-wind-val" x="0" y="6" text-anchor="middle" fill="#7dd3fc" font-size="17" font-weight="800" font-family="Consolas,monospace">0 kW</text>
          <text id="topo-wind-sub" x="0" y="25" text-anchor="middle" fill="#94a3b8" font-size="10">风速 -- m/s</text>
        </g>

        <!-- 节点 3: 燃气轮机 GT (左下) -->
        <g transform="translate(95, 344)">
          <rect id="gt-card" x="-74" y="-44" width="148" height="86" rx="12" fill="#0f1b33" stroke="#fb923c" stroke-opacity="0.6" stroke-width="1.5"/>
          <text x="-58" y="-20" fill="#fb923c" font-size="14">🔥</text>
          <text x="-38" y="-20" fill="#f8fafc" font-size="12" font-weight="700">燃气轮机 GT</text>
          <text id="topo-gt-val" x="0" y="6" text-anchor="middle" fill="#fdba74" font-size="17" font-weight="800" font-family="Consolas,monospace">180 kW</text>
          <text id="topo-gt-sub" x="0" y="25" text-anchor="middle" fill="#94a3b8" font-size="10">爬坡限值 ±55kW/步</text>
        </g>

        <!-- 节点 4: 储能系统 BESS (中下) -->
        <g transform="translate(270, 355)">
          <rect id="bess-card" x="-72" y="-44" width="144" height="86" rx="12" fill="#0f1b33" stroke="#34d399" stroke-opacity="0.65" stroke-width="1.5"/>
          <!-- 电池可视化进度条 -->
          <rect x="-58" y="-32" width="16" height="62" rx="3" fill="#060b16" stroke="#34d399" stroke-width="1.2"/>
          <rect id="topo-soc-bar" x="-56" y="-1" width="12" height="29" rx="2" fill="#34d399"/>
          <text x="-32" y="-20" fill="#f8fafc" font-size="12" font-weight="700">储能 BESS</text>
          <text id="topo-bess-val" x="14" y="4" text-anchor="middle" fill="#6ee7b7" font-size="15" font-weight="800" font-family="Consolas,monospace">0 kW</text>
          <text id="topo-bess-soc" x="14" y="24" text-anchor="middle" fill="#a7f3d0" font-size="11" font-family="Consolas,monospace">SOC 50.0%</text>
        </g>

        <!-- 节点 5: 负荷中心 + 需求侧响应 (右下) -->
        <g transform="translate(445, 344)">
          <rect id="load-card" x="-74" y="-44" width="148" height="86" rx="12" fill="#0f1b33" stroke="#cbd5e1" stroke-opacity="0.5" stroke-width="1.5"/>
          <text x="-58" y="-20" fill="#e2e8f0" font-size="14">🏙</text>
          <text x="-38" y="-20" fill="#f8fafc" font-size="12" font-weight="700">负荷 &amp; 空调DR</text>
          <text id="topo-load-val" x="0" y="5" text-anchor="middle" fill="#f8fafc" font-size="17" font-weight="800" font-family="Consolas,monospace">0 kW</text>
          <text id="topo-load-sub" x="0" y="25" text-anchor="middle" fill="#34d399" font-size="10">DR 削峰 0 kW</text>
        </g>
      </svg>
    `;

    this.rotorAngle = 0;
    this.windSpeed = 0;
    this._startRotorLoop();
  }

  _startRotorLoop() {
    const spin = () => {
      const rotor = document.getElementById("wind-rotor");
      if (rotor && this.windSpeed > 1.5) {
        this.rotorAngle = (this.rotorAngle + this.windSpeed * 0.65) % 360;
        rotor.setAttribute("transform", `translate(-52, -24) rotate(${this.rotorAngle.toFixed(1)})`);
      }
      requestAnimationFrame(spin);
    };
    requestAnimationFrame(spin);
  }

  _setFlowLine(id, powerKw, color, reverse = false) {
    const el = document.getElementById(id);
    if (!el) return;
    const mag = Math.abs(powerKw);
    el.setAttribute("stroke", color);
    if (mag < 5) {
      el.classList.remove("active-fwd", "active-rev");
      el.setAttribute("stroke-opacity", "0.18");
      el.setAttribute("stroke-width", "2");
      return;
    }
    const width = Math.min(6.5, 2.2 + (mag / 500) * 4.2);
    const dur = Math.max(0.32, 2.2 - (mag / 550) * 1.65);
    el.setAttribute("stroke-opacity", "0.92");
    el.setAttribute("stroke-width", width.toFixed(1));
    el.style.setProperty("--flow-dur", `${dur.toFixed(2)}s`);
    el.classList.toggle("active-fwd", !reverse);
    el.classList.toggle("active-rev", reverse);
  }

  update(frame, activeInjections = {}) {
    if (!frame) return;
    this.windSpeed = frame.wind_speed_ms || 0;

    // 1. 中央母线频率与颜色
    const freqEl = document.getElementById("topo-freq");
    const busRing = document.getElementById("bus-ring");
    const busSub = document.getElementById("topo-bus-sub");

    freqEl.textContent = `${frame.frequency_hz.toFixed(2)} Hz`;
    busSub.textContent = `惯量 H=${frame.h_eff_s.toFixed(2)}s`;

    if (frame.status === "CRITICAL") {
      freqEl.setAttribute("fill", "#ef4444");
      busRing.setAttribute("stroke", "#ef4444");
      busRing.setAttribute("filter", "url(#glow-red)");
    } else if (frame.status === "WARNING") {
      freqEl.setAttribute("fill", "#f59e0b");
      busRing.setAttribute("stroke", "#f59e0b");
      busRing.setAttribute("filter", "url(#glow-cyan)");
    } else {
      freqEl.setAttribute("fill", "#34d399");
      busRing.setAttribute("stroke", "#22d3ee");
      busRing.setAttribute("filter", "url(#glow-cyan)");
    }

    // 2. 光伏节点
    document.getElementById("topo-pv-val").textContent = `${frame.pv_used_kw.toFixed(0)} kW`;
    const pvSub = document.getElementById("topo-pv-sub");
    if (frame.curtail_kw > 5) {
      pvSub.textContent = `弃光/风 ${frame.curtail_kw.toFixed(0)} kW`;
      pvSub.setAttribute("fill", "#f59e0b");
    } else if (frame.cloud_cover > 0.55) {
      pvSub.textContent = `⛈ 乌云遮挡 ${(frame.cloud_cover * 100).toFixed(0)}%`;
      pvSub.setAttribute("fill", "#fca5a5");
    } else {
      pvSub.textContent = `可用 ${frame.pv_avail_kw.toFixed(0)} kW`;
      pvSub.setAttribute("fill", "#94a3b8");
    }
    this._setFlowLine("flow-pv", frame.pv_used_kw, "#facc15", false);

    // 3. 风电节点
    document.getElementById("topo-wind-val").textContent = `${frame.wind_used_kw.toFixed(0)} kW`;
    document.getElementById("topo-wind-sub").textContent = `风速 ${frame.wind_speed_ms.toFixed(1)} m/s`;
    this._setFlowLine("flow-wind", frame.wind_used_kw, "#38bdf8", false);

    // 4. 燃气轮机节点
    const gtCard = document.getElementById("gt-card");
    const gtSub = document.getElementById("topo-gt-sub");
    document.getElementById("topo-gt-val").textContent = `${frame.gt_kw.toFixed(0)} kW`;
    if (activeInjections.gt_outage > 0) {
      gtCard.setAttribute("stroke", "#ef4444");
      gtSub.textContent = "💥 故障降容 45%";
      gtSub.setAttribute("fill", "#fca5a5");
    } else {
      gtCard.setAttribute("stroke", "#fb923c");
      gtSub.textContent = `容量占比 ${(frame.gt_kw / 6.0).toFixed(0)}%`;
      gtSub.setAttribute("fill", "#94a3b8");
    }
    this._setFlowLine("flow-gt", frame.gt_kw, "#fb923c", false);

    // 5. 储能 BESS 节点（正=向母线放电，负=从母线充电）
    const socPct = frame.bess_soc * 100;
    const socBar = document.getElementById("topo-soc-bar");
    const barH = Math.max(2, Math.min(58, (socPct / 100) * 58));
    socBar.setAttribute("y", (28 - barH).toFixed(1));
    socBar.setAttribute("height", barH.toFixed(1));
    const socColor = socPct <= 16 ? "#ef4444" : socPct <= 30 ? "#f59e0b" : "#34d399";
    socBar.setAttribute("fill", socColor);

    const bessValEl = document.getElementById("topo-bess-val");
    if (frame.bess_kw > 2) {
      bessValEl.textContent = `放电 +${frame.bess_kw.toFixed(0)}`;
      bessValEl.setAttribute("fill", "#34d399");
      this._setFlowLine("flow-bess", frame.bess_kw, "#34d399", false); // BESS -> Bus
    } else if (frame.bess_kw < -2) {
      bessValEl.textContent = `充电 ${frame.bess_kw.toFixed(0)}`;
      bessValEl.setAttribute("fill", "#22d3ee");
      this._setFlowLine("flow-bess", Math.abs(frame.bess_kw), "#22d3ee", true); // Bus -> BESS
    } else {
      bessValEl.textContent = `待机 0 kW`;
      bessValEl.setAttribute("fill", "#94a3b8");
      this._setFlowLine("flow-bess", 0, "#34d399", false);
    }
    document.getElementById("topo-bess-soc").textContent = `SOC ${socPct.toFixed(1)}%`;

    // 6. 负荷与需求侧响应节点
    const loadCard = document.getElementById("load-card");
    const loadSub = document.getElementById("topo-load-sub");
    const servedLoad = Math.max(0, frame.base_load_kw - frame.dr_kw - frame.shed_kw);
    document.getElementById("topo-load-val").textContent = `${servedLoad.toFixed(0)} kW`;

    if (frame.shed_kw > 3) {
      loadCard.setAttribute("stroke", "#ef4444");
      loadSub.textContent = `🚨 停电切负荷 -${frame.shed_kw.toFixed(0)} kW`;
      loadSub.setAttribute("fill", "#fca5a5");
      this._setFlowLine("flow-load", servedLoad, "#ef4444", false);
    } else if (frame.dr_kw > 5) {
      loadCard.setAttribute("stroke", "#34d399");
      loadSub.textContent = `❄ 空调削峰 -${frame.dr_kw.toFixed(0)} kW`;
      loadSub.setAttribute("fill", "#34d399");
      this._setFlowLine("flow-load", servedLoad, "#e2e8f0", false);
    } else {
      loadCard.setAttribute("stroke", "#cbd5e1");
      loadSub.textContent = `原始需求 ${frame.base_load_kw.toFixed(0)} kW`;
      loadSub.setAttribute("fill", "#94a3b8");
      this._setFlowLine("flow-load", servedLoad, "#e2e8f0", false);
    }
  }
}

window.MicrogridTopology = MicrogridTopology;
