/**
 * 城市微电网沙盒：交互式 5 步新手引导 + 图解速查手册 + 1 行实时智能电网诊断顾问
 */

const MANUAL_TABS = {
  flow: `
    <div class="m-block">
      <h4>⚡ 光点流向到底怎么看？</h4>
      <ul>
        <li><strong>发电厂 → 变电站 → 城市楼宇</strong> 是正常送电方向；储能/抽蓄充水充电时光点流进去，放水放电时光点流出来。</li>
        <li><strong>环网里光点偶尔“掉头反流”完全正常！</strong> 那代表另一侧绿电充裕正在绕路支援，<strong>重点盯颜色（负载率），不用纠结流向！</strong></li>
      </ul>
    </div>
    <div class="m-block">
      <h4>🎨 电线颜色与母线电压速查</h4>
      <div class="m-grid-2">
        <div>
          <p><span class="m-pill-ok">━ 青蓝色 (&lt;75%)</span>：线路畅通，运行健康。</p>
          <p><span class="m-pill-warn">━ 琥珀黄 (75%~100%)</span>：重载预警，准备分流或扩容。</p>
          <p><span class="m-pill-bad">━ 亮红色 (&gt;100%)</span>：严重过载，持续 5 步自动跳闸！</p>
          <p><span class="m-pill-bad">┄ 红色虚线</span>：已跳闸断开，点选线路可抢修或升级。</p>
        </div>
        <div>
          <p><span class="m-pill-ok">顶栏频率 49.8~50.2 Hz</span>：有功供需平衡。</p>
          <p><span class="m-pill-ok">顶栏电压 0.95~1.05 pu</span>：无功电压合格。</p>
          <p><span class="m-pill-warn">◯ 橙色脉冲环 (&lt;0.95 pu)</span>：母线欠压，需补容性无功 (+Q)。</p>
          <p><span class="m-pill-bad">◯ 紫色脉冲环 (&gt;1.05 pu)</span>：轻载过压，需吸无功 (-Q)。</p>
        </div>
      </div>
    </div>
  `,
  layout: `
    <div class="m-block">
      <h4>🏗️ 合理电网布局 4 条铁律（照着摆绝对稳）</h4>
      <ul>
        <li><strong>① 绝不走单线独木桥（拉环形双通道）</strong>：西侧电源到东侧城市至少留 2～3 条跨河并联线路，并把东城 4 个城区连成闭环。这样单线雷击跳闸（N-1）也不会全城黑灯。</li>
        <li><strong>② 光伏电站要“分散摆”</strong>：把两座光伏至少隔开 3～4 格放置，这样移动积雨云飘过时只会遮挡一半光伏，另一半照常输出。</li>
        <li><strong>③ 燃机/储能尽量贴近城市负荷</strong>：在东城负荷区旁就地建储能或燃机，就近供电可直接砍半跨河主干线的潮流压力。</li>
        <li><strong>④ 善用双回加强线与变电站中继</strong>：对必经核心干线点击「⬆ 升级双回线 (720kW)」扩容，或用变电站中继拉长距离翻山线。</li>
      </ul>
    </div>
  `,
  pq: `
    <div class="m-block">
      <h4>🎛 有功调频 (P-f) 与无功调压 (Q-V) 对照表</h4>
      <div class="m-grid-2">
        <div>
          <p><strong>🔺 最大运行方式（夏季重载）</strong></p>
          <p>空调感性负荷暴涨 + 线路损耗大 → <strong>末端低电压 (&lt;0.95 pu)</strong>。</p>
          <p class="m-pill-ok">解法：点选 🟦并联电容器 切到 2~3 档 (+Q)，或点燃机/水电拉高励磁无功 (+Q)，或调高变电站 OLTC 分接头。</p>
        </div>
        <div>
          <p><strong>🔻 最小运行方式（深夜轻载）</strong></p>
          <p>长线分布电容充电无功过剩（费兰蒂效应）→ <strong>全网过电压 (&gt;1.05 pu)</strong>。</p>
          <p class="m-pill-ok">解法：点选 🟪并联电抗器 切到 2~3 档 (-Q)，或令燃机/水电进相运行（无功滑块往负方向拉）。</p>
        </div>
      </div>
    </div>
    <div class="m-block">
      <h4>🔒 手动接管与自动调度</h4>
      <p>简单负荷波动系统会自动 AGC 调节；遇到复合极端故障时，点击地图上任意燃机/水电/储能，即可在右侧手动锁定出力 P、调励磁无功 Q 或投切无功档位。</p>
    </div>
  `,
  hydro: `
    <div class="m-block">
      <h4>⛰ 3D 地形选址黄金法则（记得打开左上角资源图层！）</h4>
      <ul>
        <li><strong>💨 风电</strong>：点开「💨 风能」图找高海拔山脊迎风面（风速放大 1.4x，功率按 v³ 可差 3 倍！）。</li>
        <li><strong>💧 调节水电 &amp; ♻️ 抽水蓄能</strong>：点开「💧 水头」图找河道落差 ΔH 最大的峡谷陡段（P ∝ Q·ΔH；抽水蓄能要求 ΔH ≥ 22m）。</li>
        <li><strong>☀️ 光伏</strong>：点开「☀️ 阳坡」图选向阳南坡与高海拔台地，避开背阴北坡和深谷阴影。</li>
      </ul>
    </div>
    <div class="m-block">
      <h4>🌊 涨水期 vs 🏜 枯水期机组角色分工</h4>
      <ul>
        <li><strong>涨水期（丰水）</strong>：来水极丰 → 水电站默认 <strong>[基] 扛基荷满发</strong> 防止水库满溢弃水，燃机承担调峰。</li>
        <li><strong>枯水期（枯水）</strong>：来水稀缺 → 燃机默认 <strong>[基] 扛稳态基荷</strong>，水电站转为 <strong>[调] 调峰调频</strong>（深夜低谷蓄水、早晚高峰快速开闸顶峰稳频）。</li>
      </ul>
    </div>
  `,
};

const TOUR_STEPS = [
  {
    id: "play",
    title: "启动仿真，看懂潮流与颜色",
    desc: "点击顶栏「▶ 开始风暴」或「⏭ 单步」，观察输电线上的发光潮流：青蓝=畅通、琥珀黄=重载、亮红=过载预警。",
    tip: "目标：点击顶栏的「▶ 开始风暴」或「⏭」推进仿真",
    highlight: "#btn-play",
    eventMatch: ["play", "step"],
  },
  {
    id: "line",
    title: "消除线路拥堵（扩容或拉环网）",
    desc: "当线路变黄或变红时，有两种经典电网解法：① 用「🔍 检视」点中线路→点右侧「⬆ 升级双回线」；② 选底部「⚡ 拉电线」在西区与东城之间补拉一条并联环网线。",
    tip: "目标：架设 1 条新输电线，或将任意线路升级为双回加强线",
    highlight: '.tool-btn[data-tool="line"]',
    eventMatch: ["add_line", "upgrade_line", "repair_line"],
  },
  {
    id: "voltage",
    title: "治理最大/最小运行方式电压越限",
    desc: "左上角把运行方式切到「🔺 最大运行方式」看受端橙色欠压（或「🔻 最小方式」看紫色过压），然后点击地图上的 🟦电容器 / 🟪电抗器，在右侧切换档位把电压拉回绿色安全带！",
    tip: "目标：切换一次最大/最小运行方式，或投切一次电容器/电抗器/OLTC",
    highlight: "#opmode-select",
    eventMatch: ["op_mode", "node_control"],
  },
  {
    id: "hydro",
    title: "体验枯水期水电调峰调频",
    desc: "左上角将水期切为「🏜 枯水期」，系统会自动把水电站切换为「⛰ 调峰调频」（低谷蓄水、高峰快响顶峰），燃机改扛基荷；点击水电站可在右侧查看水库库容并随时手动切换工种。",
    tip: "目标：切换一次涨/枯水期，或在右侧切换一次机组运行工种",
    highlight: "#hydro-regime-select",
    eventMatch: ["hydro_regime", "unit_role"],
  },
  {
    id: "build_save",
    title: "按 3D 地形选址建造 & 保存蓝图",
    desc: "点开左上角「💨 风能 / ☀️ 阳坡 / 💧 水头」图层找到高效率黄金地块，新建 1 座电站（如山地风电或高落差抽蓄站），或点顶栏「💾 蓝图存档」把满意的布局存下来！",
    tip: "目标：在地图上新建任意 1 座设施，或保存 1 份布局蓝图",
    highlight: "#btn-saves",
    eventMatch: ["build", "save_blueprint"],
  },
];

class GridTutorialController {
  constructor(callbacks) {
    this.cb = callbacks || {};
    this.tourActive = false;
    this.stepIndex = 0;
    this.completedSteps = new Set();
    this.advisorEnabled = true;
    this.advisorTarget = null; // { type: "line"|"node", id: string }

    this._bindEvents();
    this._renderManualTab("flow");
  }

  initFirstVisit() {
    const seen = localStorage.getItem("gridcity_onboarded_v1");
    if (!seen) {
      document.getElementById("welcome-modal").classList.remove("hidden");
    }
  }

  _markSeen() {
    localStorage.setItem("gridcity_onboarded_v1", "1");
    document.getElementById("welcome-modal").classList.add("hidden");
  }

  _clearHighlight() {
    document.querySelectorAll(".tour-highlight").forEach((el) => el.classList.remove("tour-highlight"));
  }

  startTour(startIdx = 0) {
    this._markSeen();
    document.getElementById("manual-modal").classList.add("hidden");
    this.tourActive = true;
    this.stepIndex = Math.max(0, Math.min(TOUR_STEPS.length - 1, startIdx));
    document.getElementById("tour-card").classList.remove("hidden");
    this._renderTourStep();
  }

  stopTour() {
    this.tourActive = false;
    this._clearHighlight();
    document.getElementById("tour-card").classList.add("hidden");
  }

  openManual(tabId = "flow") {
    this._markSeen();
    this._renderManualTab(tabId);
    document.getElementById("manual-modal").classList.remove("hidden");
  }

  _renderManualTab(tabId) {
    document.querySelectorAll(".mtab").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabId);
    });
    document.getElementById("manual-body").innerHTML = MANUAL_TABS[tabId] || MANUAL_TABS.flow;
  }

  _renderTourStep() {
    this._clearHighlight();
    const step = TOUR_STEPS[this.stepIndex];
    const done = this.completedSteps.has(step.id);

    const card = document.getElementById("tour-card");
    card.classList.toggle("step-done", done);
    document.getElementById("tour-step-badge").textContent = `步骤 ${this.stepIndex + 1} / ${TOUR_STEPS.length}`;
    document.getElementById("tour-title").textContent = step.title;
    document.getElementById("tour-desc").textContent = step.desc;

    const tipEl = document.getElementById("tour-tip");
    tipEl.textContent = done ? "✅ 本步目标已完成！点击「下一步」继续，或继续自由探索" : step.tip;
    tipEl.classList.toggle("done", done);

    document.getElementById("tour-prev").disabled = this.stepIndex === 0;
    document.getElementById("tour-next").textContent =
      this.stepIndex === TOUR_STEPS.length - 1 ? "🎉 完成引导" : "下一步 ▸";

    const dots = document.getElementById("tour-dots");
    dots.innerHTML = TOUR_STEPS.map((st, idx) => {
      const cls = idx === this.stepIndex ? "active" : this.completedSteps.has(st.id) ? "done" : "";
      return `<span class="tour-dot ${cls}"></span>`;
    }).join("");

    if (!done && step.highlight) {
      const target = document.querySelector(step.highlight);
      if (target) target.classList.add("tour-highlight");
    }
  }

  // 当玩家在游戏里执行真实动作时调用，自动检测当前引导步骤是否达成！
  notifyAction(eventName) {
    if (!this.tourActive) return;
    const step = TOUR_STEPS[this.stepIndex];
    if (!step || this.completedSteps.has(step.id)) return;
    if (step.eventMatch.includes(eventName)) {
      this.completedSteps.add(step.id);
      this._renderTourStep();
      if (this.cb.onToast) {
        this.cb.onToast(`✅ 引导步骤 ${this.stepIndex + 1} 完成：${step.title}！`, true);
      }
      // 1.3 秒后自动推进到下一步（最后一步保留完成态让用户手动关闭）
      const curIdx = this.stepIndex;
      if (curIdx < TOUR_STEPS.length - 1) {
        setTimeout(() => {
          if (this.tourActive && this.stepIndex === curIdx) {
            this.stepIndex += 1;
            this._renderTourStep();
          }
        }, 1350);
      }
    }
  }

  // ==================== 1 行实时智能电网诊断小顾问 ====================
  updateAdvisor(state) {
    const bar = document.getElementById("advisor-bar");
    if (!state || !this.advisorEnabled) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");

    const s = state.sim;
    const textEl = document.getElementById("advisor-text");
    const hintEl = document.getElementById("advisor-action-hint");
    this.advisorTarget = null;

    let level = "ok";
    let msg = `全网运行健康：频率 ${s.frequency_hz.toFixed(2)}Hz · 电压 ${s.v_min_pu.toFixed(2)}~${s.v_max_pu.toFixed(2)}pu · 线路畅通`;
    let hint = "";

    const tripped = state.lines.find((l) => l.tripped);
    const hottest = state.lines
      .filter((l) => !l.tripped)
      .sort((a, b) => b.loading_pct - a.loading_pct)[0];
    const blackoutNode = state.nodes.find((n) => state.catalog[n.btype].category === "load" && !n.powered);

    // 检测新建但尚未连线的孤立电源/储能
    const connectedIds = new Set();
    state.lines.forEach((l) => {
      if (!l.tripped) {
        connectedIds.add(l.u);
        connectedIds.add(l.v);
      }
    });
    const isolatedGen = state.nodes.find(
      (n) => ["gen", "storage", "reactive"].includes(state.catalog[n.btype].category) && !connectedIds.has(n.id)
    );

    if (tripped) {
      level = "crit";
      msg = `线路 ${tripped.id} 已过流跳闸！请点此选中后点击右侧「⬆ 升级双回线」或「🔧 抢修合闸」`;
      hint = "点击定位 ▸";
      this.advisorTarget = { type: "line", id: tripped.id };
    } else if (blackoutNode) {
      level = "crit";
      msg = `「${blackoutNode.label}」正在停电！请检查跨河连线、增加电源，或在东城就地加建储能`;
      hint = "点击定位 ▸";
      this.advisorTarget = { type: "node", id: blackoutNode.id };
    } else if (hottest && hottest.loading_pct >= 85) {
      level = hottest.loading_pct >= 100 ? "crit" : "warn";
      msg = `线路 ${hottest.id} 负载率 ${hottest.loading_pct.toFixed(0)}%${hottest.loading_pct >= 100 ? "（即将跳闸！）" : "（重载预警）"}：点此升级双回线，或用「⚡拉电线」补环网分流`;
      hint = "点击定位 ▸";
      this.advisorTarget = { type: "line", id: hottest.id };
    } else if (s.low_v_nodes > 0) {
      level = "warn";
      const cap = state.nodes.find((n) => n.btype === "capacitor" && n.tap_steps < 3);
      const gt = state.nodes.find((n) => n.btype === "gt");
      if (cap) {
        msg = `检测到 ${s.low_v_nodes} 处母线欠压（最低 ${s.v_min_pu.toFixed(2)}pu）：点此选中「${cap.label}」提高投入档位 (+Q)`;
        hint = "点击调电容 ▸";
        this.advisorTarget = { type: "node", id: cap.id };
      } else if (gt) {
        msg = `母线欠压（最低 ${s.v_min_pu.toFixed(2)}pu）：请新建 🟦并联电容器，或点此抬高燃机励磁无功 (+Q)`;
        hint = "点击调励磁 ▸";
        this.advisorTarget = { type: "node", id: gt.id };
      } else {
        msg = `母线欠压（最低 ${s.v_min_pu.toFixed(2)}pu）：请在东城负荷旁建造 🟦并联电容器 补无功`;
      }
    } else if (s.high_v_nodes > 0) {
      level = "warn";
      const reac = state.nodes.find((n) => n.btype === "reactor" && n.tap_steps < 3);
      const gt = state.nodes.find((n) => n.btype === "gt");
      if (reac) {
        msg = `检测到 ${s.high_v_nodes} 处轻载过电压（最高 ${s.v_max_pu.toFixed(2)}pu）：点此选中「${reac.label}」投入 -Q 档位压压`;
        hint = "点击调电抗 ▸";
        this.advisorTarget = { type: "node", id: reac.id };
      } else if (gt) {
        msg = `轻载过电压（最高 ${s.v_max_pu.toFixed(2)}pu）：请新建 🟪并联电抗器，或点此令燃机进相 (-Q) 降压`;
        hint = "点击进相 ▸";
        this.advisorTarget = { type: "node", id: gt.id };
      } else {
        msg = `轻载过电压（最高 ${s.v_max_pu.toFixed(2)}pu）：请建造 🟪并联电抗器 吸收多余充电无功`;
      }
    } else if (Math.abs(s.frequency_hz - 50.0) >= 0.25) {
      level = "warn";
      msg = `系统频率偏离 (${s.frequency_hz.toFixed(2)}Hz)：建议检查储能 SOC、开启水电/抽蓄调峰，或增加可控燃机`;
    } else if (isolatedGen) {
      level = "warn";
      msg = `「${isolatedGen.label}」尚未连线入网：按 [8] 选「⚡拉电线」将其连到变电站或邻近节点`;
      hint = "点击定位 ▸";
      this.advisorTarget = { type: "node", id: isolatedGen.id };
    } else if (s.spilling_now_kw > 25) {
      level = "warn";
      const hydro = state.nodes.find((n) => n.btype === "hydro" && n.spillage_kw > 25);
      msg = `涨水期水库溢洪弃水 ${s.spilling_now_kw.toFixed(0)}kW：可点选水电站设为「🏭 扛基荷」满发或建抽蓄消纳`;
      if (hydro) {
        hint = "点击定位 ▸";
        this.advisorTarget = { type: "node", id: hydro.id };
      }
    }

    bar.className = `advisor-bar ${level}`;
    textEl.textContent = msg;
    hintEl.textContent = hint;
  }

  _bindEvents() {
    // 欢迎弹窗按钮
    document.getElementById("btn-welcome-tour").addEventListener("click", () => this.startTour(0));
    document.getElementById("btn-welcome-manual").addEventListener("click", () => this.openManual("flow"));
    document.getElementById("btn-welcome-skip").addEventListener("click", () => this._markSeen());

    // 顶栏「❓ 引导/手册」按钮 -> 打开手册（内含一键开启 5 步交互引导）
    document.getElementById("btn-help").addEventListener("click", () => this.openManual("flow"));
    document.getElementById("manual-close").addEventListener("click", () => {
      document.getElementById("manual-modal").classList.add("hidden");
    });
    document.getElementById("btn-manual-start-tour").addEventListener("click", () => this.startTour(0));

    // 手册分页
    document.querySelectorAll(".mtab").forEach((btn) => {
      btn.addEventListener("click", () => this._renderManualTab(btn.dataset.tab));
    });

    // 任务浮卡按钮
    document.getElementById("tour-close").addEventListener("click", () => this.stopTour());
    document.getElementById("tour-prev").addEventListener("click", () => {
      if (this.stepIndex > 0) {
        this.stepIndex -= 1;
        this._renderTourStep();
      }
    });
    document.getElementById("tour-next").addEventListener("click", () => {
      if (this.stepIndex < TOUR_STEPS.length - 1) {
        this.stepIndex += 1;
        this._renderTourStep();
      } else {
        this.stopTour();
        if (this.cb.onToast) this.cb.onToast("🎉 恭喜通关全部新手引导！尽情自由规划你的电网吧！", true);
      }
    });

    // 实时诊断条开关 & 点击一键定位目标！
    document.getElementById("btn-advisor-toggle").addEventListener("click", (e) => {
      this.advisorEnabled = e.target.classList.toggle("active");
      if (this.cb.onAdvisorToggle) this.cb.onAdvisorToggle();
    });

    document.getElementById("advisor-bar").addEventListener("click", () => {
      if (this.advisorTarget && this.cb.onLocateTarget) {
        this.cb.onLocateTarget(this.advisorTarget);
      }
    });
  }
}

window.GridTutorialController = GridTutorialController;
