/**
 * 2.5D 城市微电网沙盒交互逻辑控制器
 */

const cityApp = {
  state: null,
  playing: false,
  speedLevel: 2,
  timerId: null,
  busy: false,
  selectedNodeId: null,
  selectedLineId: null,
  selectedTileCoord: null,
  toastTimer: null,
  reportShownKey: null,
  lastCashShown: null,
  lastEventSeqSeen: 0,
  unlockBannerTimer: null,
  pureView: false,
  setupChoice: {
    city_scale: "city",
    difficulty: "normal",
    realism: "standard",
    terrain_preset: "canyon_hydro",
  },
};

let engine = null;
let tutorial = null;

async function apiGet(url) {
  if (window.OFFLINE_GRID_API) return window.OFFLINE_GRID_API.request("GET", url);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function apiPost(url, body = {}) {
  if (window.OFFLINE_GRID_API) return window.OFFLINE_GRID_API.request("POST", url, body);
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function apiDelete(url) {
  if (window.OFFLINE_GRID_API) return window.OFFLINE_GRID_API.request("DELETE", url);
  const r = await fetch(url, { method: "DELETE" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function showToast(msg, ok = false) {
  const box = document.getElementById("toast-box");
  box.textContent = msg;
  box.classList.remove("hidden", "ok");
  if (ok) box.classList.add("ok");
  if (cityApp.toastTimer) clearTimeout(cityApp.toastTimer);
  cityApp.toastTimer = setTimeout(() => box.classList.add("hidden"), 2800);
}

function drawMiniFreq(history) {
  const canvas = document.getElementById("mini-freq-canvas");
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(160, Math.floor(rect.width));
  const h = Math.max(50, Math.floor(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const yMin = 49.0;
  const yMax = 51.0;
  const mapY = (v) => 6 + ((yMax - v) / (yMax - yMin)) * (h - 12);

  // 50Hz 中线 & ±0.5Hz 红线
  ctx.strokeStyle = "rgba(52,211,153,0.35)";
  ctx.beginPath(); ctx.moveTo(0, mapY(50)); ctx.lineTo(w, mapY(50)); ctx.stroke();
  ctx.strokeStyle = "rgba(239,68,68,0.5)";
  ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(0, mapY(49.5)); ctx.lineTo(w, mapY(49.5)); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, mapY(50.5)); ctx.lineTo(w, mapY(50.5)); ctx.stroke();
  ctx.setLineDash([]);

  if (!history || history.length < 2) return;
  ctx.beginPath();
  ctx.strokeStyle = "#22d3ee";
  ctx.lineWidth = 1.8;
  history.forEach((pt, idx) => {
    const x = (idx / Math.max(1, history.length - 1)) * (w - 8) + 4;
    const y = mapY(Math.max(yMin, Math.min(yMax, pt.freq)));
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function renderInspector() {
  const titleEl = document.getElementById("insp-title");
  const badgeEl = document.getElementById("insp-badge");
  const bodyEl = document.getElementById("insp-body");
  if (!cityApp.state) return;
  const secInsp = document.getElementById("sec-inspector");
  if (secInsp) secInsp.classList.remove("compact-empty");

  const isGame = cityApp.state.app_mode === "game" && !!cityApp.state.game;
  const isCasual = isGame && cityApp.state.game.realism === "casual";

  if (cityApp.selectedNodeId) {
    const node = cityApp.state.nodes.find((n) => n.id === cityApp.selectedNodeId);
    if (!node) {
      cityApp.selectedNodeId = null;
    } else {
      const meta = cityApp.state.catalog[node.btype];
      const tile = cityApp.state.tiles[node.y][node.x];
      const lv = node.level || 1;
      const lvMult = lv >= 2 && meta.upgrade && meta.upgrade.power_mult ? meta.upgrade.power_mult : 1.0;
      titleEl.textContent = `${lv >= 2 ? "★ " : "📍 "}${node.label}`;
      badgeEl.textContent = `${lv >= 2 ? "Lv.2 · " : ""}${meta.name} · ${tile.elevation_m.toFixed(0)}m`;
      const isLoad = meta.category === "load";
      const vClass = node.voltage_status === "LOW" ? "accent-amber" : node.voltage_status === "HIGH" ? "accent-red" : "accent-green";
      const vTxt = `${node.voltage_pu.toFixed(3)} pu${node.voltage_status === "LOW" ? " ↓欠压" : node.voltage_status === "HIGH" ? " ↑过压" : ""}`;

      const extraRows = isLoad
        ? `
          <div class="insp-kv"><span>有功获电 / 需求</span><strong class="mono ${node.powered ? "accent-green" : "accent-red"}">${node.served_kw.toFixed(0)}/${node.demand_kw.toFixed(0)}kW</strong></div>
          <div class="insp-kv"><span>母线电压 V</span><strong class="mono ${vClass}">${vTxt}</strong></div>
          <div class="insp-kv"><span>感性无功需求</span><strong class="mono accent-amber">${node.q_demand_kvar.toFixed(0)} kvar</strong></div>
          <div class="insp-kv"><span>DR削峰 / 停电</span><strong class="mono ${node.shed_kw > 1 ? "accent-red" : "accent-cyan"}">${node.dr_kw.toFixed(0)} / ${node.shed_kw.toFixed(0)}kW</strong></div>
        `
        : `
          <div class="insp-kv"><span>实时有功 P</span><strong class="mono accent-green">${node.output_kw.toFixed(0)} kW</strong></div>
          <div class="insp-kv"><span>实时无功 Q</span><strong class="mono accent-cyan">${node.q_kvar >= 0 ? "+" : ""}${node.q_kvar.toFixed(0)} kvar</strong></div>
          <div class="insp-kv"><span>母线电压 V</span><strong class="mono ${vClass}">${vTxt}</strong></div>
          <div class="insp-kv"><span>海拔 / 效率</span><strong class="mono">${tile.elevation_m.toFixed(0)}m / ${node.site_eff_pct.toFixed(0)}%</strong></div>
          ${node.btype === "bess" ? `<div class="insp-kv"><span>电池 SOC</span><strong class="mono accent-cyan">${(node.soc * 100).toFixed(1)}%</strong></div>` : ""}
          ${node.btype === "pumped_hydro" ? `<div class="insp-kv"><span>上水库水位</span><strong class="mono accent-cyan">${(node.soc * 100).toFixed(1)}% (ΔH=${tile.head_m.toFixed(0)}m)</strong></div>` : ""}
          ${node.btype === "hydro" ? `<div class="insp-kv"><span>水库库容 / 入流</span><strong class="mono accent-cyan">${(node.soc * 100).toFixed(0)}% / ${node.inflow_kw.toFixed(0)}kW</strong></div>` : ""}
          ${node.btype === "hydro" ? `<div class="insp-kv"><span>落差 / 弃水</span><strong class="mono ${node.spillage_kw > 5 ? "accent-amber" : ""}">ΔH=${tile.head_m.toFixed(0)}m / ${node.spillage_kw.toFixed(0)}kW</strong></div>` : ""}
          ${node.btype === "wind" ? `<div class="insp-kv"><span>山脊风速放大</span><strong class="mono accent-cyan">${tile.wind_mult.toFixed(2)}x</strong></div>` : ""}
          ${node.btype === "pv" ? `<div class="insp-kv"><span>头顶云遮</span><strong class="mono accent-amber">${(node.cloud_shade * 100).toFixed(0)}%</strong></div>` : ""}
        `;

      // === 构建交互式有功角色 / 无功调控面板 ===
      let controlHTML = "";
      if (node.btype === "gt" || node.btype === "hydro" || node.btype === "bess" || node.btype === "pumped_hydro") {
        const isStorage = node.btype === "bess" || node.btype === "pumped_hydro";
        const ratedEff = Math.round((meta.rated_kw || 220) * lvMult);
        const pMin = isStorage ? -Math.round(node.avail_kw || ratedEff) : 0;
        const pMax = node.btype === "hydro" || node.btype === "pumped_hydro" ? Math.max(120, Math.round(node.avail_kw || ratedEff)) : ratedEff;
        const qMax = meta.q_max_kvar || 160;
        const pCur = node.unit_role === "manual" ? node.p_set_kw : node.output_kw;

        const roleButtons = isStorage
          ? `
            <div class="role-btn-row" style="grid-template-columns:1fr 1fr">
              <button class="role-btn ${node.unit_role !== "manual" ? "active" : ""}" data-role="peaking">⛰ 自动调峰调频</button>
              <button class="role-btn ${node.unit_role === "manual" ? "active" : ""}" data-role="manual">🔒 手动抽放/充放</button>
            </div>
          `
          : `
            <div class="role-btn-row">
              <button class="role-btn ${node.unit_role === "baseload" ? "active" : ""}" data-role="baseload">🏭 扛基荷</button>
              <button class="role-btn ${node.unit_role === "peaking" ? "active" : ""}" data-role="peaking">⛰ 调峰调频</button>
              <button class="role-btn ${node.unit_role === "manual" ? "active" : ""}" data-role="manual">🔒 手动出力</button>
            </div>
          `;

        const qCtrlHTML = isCasual
          ? `<div class="load-lock-note" style="margin-top:4px">🛡 休闲保电：自动 AVC 稳压护航（切至进阶/硬核可手动调励磁）</div>`
          : `
            <div class="ctrl-row-head" style="margin-top:4px">
              <span>🎛 励磁无功 Q（进相降压 / 滞相升压）</span>
              <strong id="insp-qset-lbl" class="mono accent-cyan">${node.q_set_kvar >= 0 ? "+" : ""}${node.q_set_kvar.toFixed(0)} kvar</strong>
            </div>
            <input id="insp-qset" type="range" min="${-qMax}" max="${qMax}" step="10" value="${Math.round(node.q_set_kvar)}" />
          `;

        controlHTML = `
          <div class="ctrl-panel-box">
            <div class="ctrl-row-head">
              <span>⚡ 机组运行工种与有功调度</span>
            </div>
            ${roleButtons}
            <div class="ctrl-row-head" style="margin-top:3px">
              <span>${isStorage ? "手动功率 (-抽水/充电 | +放水/放电)" : "手动有功出力设定"}</span>
              <strong id="insp-pset-lbl" class="mono accent-green">${pCur >= 0 && isStorage ? "+" : ""}${pCur.toFixed(0)} kW</strong>
            </div>
            <input id="insp-pset" type="range" min="${pMin}" max="${pMax}" step="10" value="${Math.round(pCur)}" />
            ${qCtrlHTML}
          </div>
        `;
      } else if (node.btype === "capacitor" || node.btype === "reactor") {
        const isReac = node.btype === "reactor";
        const qMult = lv >= 2 && meta.upgrade && meta.upgrade.q_mult ? meta.upgrade.q_mult : 1.0;
        const unitQ = Math.round(meta.step_kvar * qMult);
        controlHTML = `
          <div class="ctrl-panel-box">
            <div class="ctrl-row-head">
              <span>${isReac ? "🟪 并联电抗器分档 (-Q 压低过压)" : "🟦 并联电容器分档 (+Q 抬升欠压)"}</span>
              <strong class="mono accent-cyan">${node.q_kvar >= 0 ? "+" : ""}${node.q_kvar.toFixed(0)} kvar</strong>
            </div>
            <div class="tap-btn-row">
              ${[0, 1, 2, 3].map((st) => `
                <button class="tap-btn ${isReac ? "reac" : ""} ${node.tap_steps === st ? "active" : ""}" data-tap="${st}">
                  ${st === 0 ? "0 切除" : `${st}档 (${st * unitQ > 0 ? "+" : ""}${st * unitQ})`}
                </button>
              `).join("")}
            </div>
          </div>
        `;
      } else if (node.btype === "substation") {
        const tapMin = lv >= 2 ? 0.92 : 0.95;
        const tapMax = lv >= 2 ? 1.08 : 1.05;
        controlHTML = isCasual
          ? `<div class="load-lock-note">🛡 休闲保电：自动 AVC 稳压护航（升至进阶/全硬核可手动调 OLTC）</div>`
          : `
          <div class="ctrl-panel-box">
            <div class="ctrl-row-head">
              <span>🔌 有载调压分接头 (OLTC ${tapMin}~${tapMax})</span>
              <strong id="insp-oltc-lbl" class="mono accent-cyan">${node.oltc_tap.toFixed(2)} p.u.</strong>
            </div>
            <input id="insp-oltc" type="range" min="${tapMin}" max="${tapMax}" step="0.01" value="${node.oltc_tap.toFixed(2)}" />
          </div>
        `;
      }

      // === Lv.2 存量技改与跨格二期扩建卡片（悬停按钮自动在 3D 地图高亮扩建邻格） ===
      const feats = isGame && cityApp.state.game.unlocks ? cityApp.state.game.unlocks.features : { lv2_upgrade: true };
      const needsExp = !!(meta.upgrade && meta.upgrade.expand_on_upgrade);
      const expTile = node.upgrade_expand_tile || null;
      let upgradeHTML = "";
      if (meta.upgrade) {
        if (lv >= 2) {
          const expNote = node.extra_tiles && node.extra_tiles.length ? " · 已扩建占地 1×2" : "";
          upgradeHTML = `<div class="lv2-badge">★ Lv.2 ${meta.upgrade.name} 已投运${expNote} · ${meta.upgrade.detail}</div>`;
        } else if (isGame && !feats.lv2_upgrade) {
          upgradeHTML = `<div class="load-lock-note">🔒 Lv.2 存量技改（${meta.upgrade.name}）：完成「⚡ 电网降损增容改造」任务解锁</div>`;
        } else {
          const upCost = Math.round(meta.capex_wan * tile.cost_mult * meta.upgrade.cost_ratio);
          const canAfford = !isGame || cityApp.state.game.cash_wan >= upCost;
          const hasSpace = !needsExp || !!expTile;
          const canDo = canAfford && hasSpace;
          const spaceNote = needsExp
            ? hasSpace
              ? `<div style="font-size:10.5px;color:#fcd34d;margin-top:2px">📐 需扩建占地 1×2（悬停按钮可预览二期邻格 ${expTile.x},${expTile.y}）</div>`
              : `<div style="font-size:10.5px;color:#fca5a5;margin-top:2px">⛔ 周边无可用扩建空地（需相邻 1 格${node.btype === "hydro" ? "河道" : "平地"}，请先拆除腾地）</div>`
            : `<div style="font-size:10.5px;color:#7dd3fc;margin-top:2px">🏗 原地立体扩容，不额外占用周边地块</div>`;
          const btnTxt = !hasSpace
            ? "⛔ 周边无空地，无法扩建 Lv.2"
            : !canAfford
            ? `资金不足（需 ¥${upCost}万）`
            : `⬆ 立即技改升至 Lv.2${isGame ? ` (-¥${upCost}万)` : ""}`;
          upgradeHTML = `
            <div class="upgrade-box">
              <div class="upgrade-head">
                <span>⬆ 技改升级：${meta.upgrade.name}</span>
                ${isGame ? `<span class="mono ${canAfford ? "accent-amber" : "accent-red"}">¥${upCost}万</span>` : ""}
              </div>
              <div class="upgrade-detail">${meta.upgrade.detail}</div>
              ${spaceNote}
              <button class="btn btn-sm btn-gold" id="insp-upgrade-node" ${canDo ? "" : "disabled"}>
                ${btnTxt}
              </button>
            </div>
          `;
        }
      }

      const demolishHTML = isLoad
        ? `<div class="load-lock-note">🏙 城市核心用电负荷区 · 由系统开局分配，不可拆除</div>`
        : `<div class="insp-actions">
             <button class="btn btn-sm btn-red" id="insp-del-node">🗑 拆除该节点${isGame ? ` (退 ¥${(node.capex_wan * 0.7).toFixed(1)}万)` : ""}</button>
           </div>`;

      bodyEl.innerHTML = `
        <div class="insp-grid">${extraRows}</div>
        ${controlHTML}
        ${upgradeHTML}
        ${demolishHTML}
      `;

      // 绑定机组工种角色与有功/无功交互事件
      bodyEl.querySelectorAll(".role-btn").forEach((rb) => {
        rb.onclick = () => sendNodeControl(node.id, { unit_role: rb.dataset.role, p_set_kw: node.output_kw });
      });
      const pSlider = document.getElementById("insp-pset");
      if (pSlider) {
        pSlider.oninput = (e) => { document.getElementById("insp-pset-lbl").textContent = `${e.target.value} kW`; };
        pSlider.onchange = (e) => sendNodeControl(node.id, { unit_role: "manual", p_set_kw: parseFloat(e.target.value) });
      }
      const qSlider = document.getElementById("insp-qset");
      if (qSlider) {
        qSlider.oninput = (e) => {
          const v = parseFloat(e.target.value);
          document.getElementById("insp-qset-lbl").textContent = `${v >= 0 ? "+" : ""}${v} kvar`;
        };
        qSlider.onchange = (e) => sendNodeControl(node.id, { q_set_kvar: parseFloat(e.target.value) });
      }
      bodyEl.querySelectorAll(".tap-btn").forEach((tb) => {
        tb.onclick = () => sendNodeControl(node.id, { tap_steps: parseInt(tb.dataset.tap, 10) });
      });
      const oltcSlider = document.getElementById("insp-oltc");
      if (oltcSlider) {
        oltcSlider.oninput = (e) => { document.getElementById("insp-oltc-lbl").textContent = `${parseFloat(e.target.value).toFixed(2)} p.u.`; };
        oltcSlider.onchange = (e) => sendNodeControl(node.id, { oltc_tap: parseFloat(e.target.value) });
      }
      const upNodeBtn = document.getElementById("insp-upgrade-node");
      if (upNodeBtn) {
        upNodeBtn.onclick = () => {
          if (engine && engine.setExpansionPreviewTile) engine.setExpansionPreviewTile(null);
          upgradeNode(node.id);
        };
        if (needsExp && expTile && engine && engine.setExpansionPreviewTile) {
          upNodeBtn.onmouseenter = () => engine.setExpansionPreviewTile(expTile);
          upNodeBtn.onmouseleave = () => engine.setExpansionPreviewTile(null);
        }
      }
      const delBtn = document.getElementById("insp-del-node");
      if (delBtn) delBtn.onclick = () => demolishNode(node.x, node.y);
      return;
    }
  }
  if (engine && engine.setExpansionPreviewTile) engine.setExpansionPreviewTile(null);

  if (cityApp.selectedLineId) {
    const line = cityApp.state.lines.find((l) => l.id === cityApp.selectedLineId);
    if (!line) {
      cityApp.selectedLineId = null;
    } else {
      const baseC = line.base_capex_wan || line.capex_wan;
      const upCost = Math.round(baseC * 0.85);
      const bundleCost = Math.round(baseC * 0.55);
      const kv = line.voltage_kv || 10;
      const tags = [`${kv}kV`];
      if (line.upgraded) tags.push("双回");
      if (line.bundled) tags.push("双分裂");
      const s35 = line.stepup35_check || { ok: false, reason: "仅限离线/新版引擎", cost_wan: 0 };
      const feats = isGame && cityApp.state.game.unlocks ? cityApp.state.game.unlocks.features : { bundle: true, stepup35: true };
      const cashNow = isGame ? cityApp.state.game.cash_wan : 1e9;

      titleEl.textContent = `⚡ 输电线 ${line.id} (${tags.join("·")})`;
      badgeEl.textContent = line.tripped ? "已跳闸" : `${line.capacity_kw.toFixed(0)}kW`;
      bodyEl.innerHTML = `
        <div class="insp-grid">
          <div class="insp-kv"><span>实时潮流 P</span><strong class="mono">${Math.abs(line.flow_kw).toFixed(0)} kW</strong></div>
          <div class="insp-kv"><span>负载率 / 限额</span><strong class="mono ${line.loading_pct >= 95 ? "accent-red" : line.loading_pct >= 75 ? "accent-amber" : "accent-green"}">${line.loading_pct.toFixed(1)}% / ${line.capacity_kw}kW</strong></div>
          <div class="insp-kv"><span>I²R 线损</span><strong class="mono ${(line.loss_pct || 0) >= 6 ? "accent-red" : (line.loss_pct || 0) >= 3 ? "accent-amber" : "accent-green"}">${(line.loss_kw || 0).toFixed(1)}kW (${(line.loss_pct || 0).toFixed(1)}%)</strong></div>
          <div class="insp-kv"><span>阻抗 R / X</span><strong class="mono">${(line.resistance || 0).toFixed(3)} / ${line.reactance}</strong></div>
        </div>
        <div class="upgrade-box" style="margin-top:6px">
          <div class="upgrade-head"><span>🛠 线路增容与降损工程改造</span></div>
          ${!line.bundled
            ? (feats.bundle
              ? `<button class="btn btn-sm btn-green" id="insp-bundle-line" ${isGame && cashNow < bundleCost ? "disabled" : ""}>🔀 双分裂导线改造：R-42% 限额+35%${isGame ? ` (¥${bundleCost}万)` : ""}</button>`
              : `<div class="load-lock-note" style="margin-top:2px;text-align:left">🔒 双分裂导线改造：完成「点亮黑灯城区」任务解锁</div>`)
            : `<div class="upgrade-detail accent-green">✓ 已完成双分裂导线改造（R -42% / X -28%）</div>`}
          ${!line.upgraded ? `<button class="btn btn-sm btn-green" id="insp-upgrade-line" ${isGame && cashNow < upCost ? "disabled" : ""}>⬆ 升级双回加强线：R-50% 限额+72%${isGame ? ` (¥${upCost}万)` : ""}</button>` : `<div class="upgrade-detail accent-green">✓ 已完成双回并列加强线（R -50% / X -45%）</div>`}
          ${kv < 35
            ? (!feats.stepup35
              ? `<div class="load-lock-note" style="margin-top:2px;text-align:left">🔒 35kV 升压主干线：建成 1 座绿电并入网后解锁</div>`
              : s35.ok
                ? `<button class="btn btn-sm btn-gold" id="insp-stepup-line" ${isGame && cashNow < s35.cost_wan ? "disabled" : ""}>⚡ 升压至 35kV 主干线：线损-86%${isGame ? ` (¥${s35.cost_wan}万)` : ""}</button><div class="upgrade-detail">${s35.note || ""}</div>`
                : `<div class="load-lock-note" style="margin-top:2px;text-align:left">⚡ 35kV 升压受限：${s35.reason}</div>`)
            : `<div class="upgrade-detail accent-amber">★ 已升压至 35kV 高压主干线（网损降 ~86%）</div>`}
        </div>
        <div class="insp-actions">
          ${line.tripped ? `<button class="btn btn-sm btn-green" id="insp-repair-line">🔧 抢修合闸${isGame ? " (¥8万)" : ""}</button>` : ""}
          <button class="btn btn-sm btn-red" id="insp-del-line">🗑 拆除此线${isGame ? ` (+¥${(line.capex_wan * 0.7).toFixed(1)}万)` : ""}</button>
        </div>
      `;
      const repBtn = document.getElementById("insp-repair-line");
      if (repBtn) repBtn.onclick = () => lineAction(line.id, "repair");
      const bunBtn = document.getElementById("insp-bundle-line");
      if (bunBtn) bunBtn.onclick = () => lineAction(line.id, "bundle");
      const upBtn = document.getElementById("insp-upgrade-line");
      if (upBtn) upBtn.onclick = () => lineAction(line.id, "upgrade");
      const s35Btn = document.getElementById("insp-stepup-line");
      if (s35Btn) s35Btn.onclick = () => lineAction(line.id, "stepup35");
      document.getElementById("insp-del-line").onclick = () => demolishLine(line.id);
      return;
    }
  }

  if (cityApp.selectedTileCoord) {
    const { x, y } = cityApp.selectedTileCoord;
    const tile = cityApp.state.tiles[y][x];
    titleEl.textContent = `⛰ 地块 (${x}, ${y}) 勘察`;
    badgeEl.textContent = tile.is_river ? "河道水文" : `${tile.elevation_m.toFixed(0)}m`;
    const aspectTxt = tile.aspect_south > 0.2 ? "向阳南坡" : tile.aspect_south < -0.2 ? "背阴北坡" : "平缓坡";
    bodyEl.innerHTML = `
      <div class="insp-grid">
        <div class="insp-kv"><span>海拔高度</span><strong class="mono">${tile.elevation_m.toFixed(1)} m</strong></div>
        <div class="insp-kv"><span>地表坡度</span><strong class="mono">${tile.slope_deg.toFixed(1)}° (${aspectTxt})</strong></div>
        <div class="insp-kv"><span>风速加速系数</span><strong class="mono accent-cyan">${tile.wind_mult.toFixed(2)}x</strong></div>
        <div class="insp-kv"><span>光伏坡向效率</span><strong class="mono accent-amber">${Math.round(tile.solar_mult * 100)}%</strong></div>
        ${tile.is_river ? `<div class="insp-kv"><span>河道水头 ΔH</span><strong class="mono accent-green">${tile.head_m.toFixed(1)} m</strong></div>` : ""}
        <div class="insp-kv"><span>土建造价系数</span><strong class="mono">${tile.cost_mult.toFixed(2)}x</strong></div>
      </div>
    `;
    return;
  }

  const hasSel = !!(cityApp.selectedNodeId || cityApp.selectedLineId || cityApp.selectedTileCoord);
  if (secInsp) secInsp.classList.toggle("compact-empty", !hasSel);

  titleEl.textContent = "🔍 检视面板";
  badgeEl.textContent = "点击地图物体";
  bodyEl.innerHTML = `<p class="insp-empty">点击建筑、输电线或空地查看参数与技改升级。</p>`;
}

function spawnCashDelta(diffWan) {
  const anchor = document.getElementById("cash-delta-anchor");
  if (!anchor || Math.abs(diffWan) < 0.45) return;
  const el = document.createElement("span");
  el.className = `cash-delta-float ${diffWan > 0 ? "pos" : "neg"}`;
  el.textContent = `${diffWan > 0 ? "+" : ""}¥${diffWan.toFixed(1)}万`;
  anchor.appendChild(el);
  setTimeout(() => el.remove(), 1500);
}

function closeAllPopovers() {
  document.querySelectorAll(".hud-popover").forEach((p) => p.classList.add("hidden"));
}

function enterGameFromTitle(mode) {
  document.getElementById("title-screen").classList.add("hidden");
  document.body.classList.remove("on-title");
  if (engine) {
    engine.setTitleOrbit(false);
    engine.centerCamera();
  }
  if (window.gridSfx) window.gridSfx.playBreaker(true);
  if (mode === "pro") {
    switchAppMode("pro");
  } else if (mode === "game_custom") {
    switchAppMode("game").then(() => openNewGameModal());
  } else {
    switchAppMode("game");
  }
}

function returnToTitleScreen() {
  setPlaying(false);
  closeAllPopovers();
  document.body.classList.remove("pure-view");
  document.getElementById("pure-view-exit").classList.add("hidden");
  cityApp.pureView = false;
  document.body.classList.add("on-title");
  document.getElementById("title-screen").classList.remove("hidden");
  if (engine) engine.setTitleOrbit(true);
}

function showUnlockBanner(title, sub) {
  const b = document.getElementById("unlock-banner");
  if (!b) return;
  document.getElementById("ub-title").textContent = title;
  document.getElementById("ub-sub").textContent = sub;
  b.classList.remove("hidden");
  if (cityApp.unlockBannerTimer) clearTimeout(cityApp.unlockBannerTimer);
  cityApp.unlockBannerTimer = setTimeout(() => b.classList.add("hidden"), 4400);
}

function updateMissionUiArrows() {
  document.querySelectorAll(".guide-pointer, .guide-pointer-side").forEach((el) => {
    el.classList.remove("guide-pointer", "guide-pointer-side");
    el.removeAttribute("data-guide-tip");
  });
  const st = cityApp.state;
  if (!st || st.app_mode !== "game" || !st.game || !st.game.mission) return;
  if (document.body.classList.contains("on-title") || cityApp.pureView) return;

  const m = st.game.mission;
  if (m.id === "m1_lightup" && engine && engine.tool !== "line") {
    const btn = document.querySelector('.tool-btn[data-tool="line"]');
    if (btn) {
      btn.classList.add("guide-pointer");
      btn.setAttribute("data-guide-tip", "👇 先点此拉电线 [8]");
    }
  } else if (m.id === "m2_green" && engine) {
    const hasGreen = st.nodes.some((n) => n.btype === "wind" || n.btype === "pv");
    if (!hasGreen && engine.tool !== "wind" && engine.tool !== "pv") {
      const btn = document.querySelector('.tool-btn[data-tool="wind"]');
      if (btn) {
        btn.classList.add("guide-pointer");
        btn.setAttribute("data-guide-tip", "👇 选风电/光伏建绿电");
      }
    } else if (hasGreen && engine.tool !== "line") {
      const btn = document.querySelector('.tool-btn[data-tool="line"]');
      if (btn) {
        btn.classList.add("guide-pointer");
        btn.setAttribute("data-guide-tip", "👇 把绿电连入主网");
      }
    }
  } else if (m.id === "m3_loss" && engine && engine.overlayMode !== "loss" && !cityApp.selectedLineId) {
    const btn = document.querySelector('.layer-btn[data-layer="loss"]');
    if (btn) {
      btn.classList.add("guide-pointer-side");
      btn.setAttribute("data-guide-tip", "👈 点此看线损热力");
    }
  }
}

function handleMissionGuideClick() {
  const st = cityApp.state;
  if (!st || !st.game || !st.game.mission) return;
  const m = st.game.mission;
  if (m.id === "m1_lightup") {
    const dark = st.nodes.find((n) => st.catalog[n.btype].category === "load" && !n.powered);
    if (dark && engine) {
      engine.focusGridTile(dark.x, dark.y, 11.2, "#fbbf24");
      setTool("line");
      showToast(`⚡ 已拉近定位到黑灯「${dark.label}」：按金色虚线箭头先点变电站再点它即可通电！`, true);
    }
  } else if (m.id === "m2_green") {
    engine.setOverlay("wind", true);
    updateLayerButtons("wind");
    setTool("wind");
    const used = new Set(st.nodes.map((n) => `${n.x}_${n.y}`));
    const bestWind = st.tiles.flat()
      .filter((t) => !t.is_river && t.biome !== "urban" && t.slope_deg <= 36 && !used.has(`${t.x}_${t.y}`))
      .sort((a, b) => b.wind_mult - a.wind_mult)[0];
    if (bestWind && engine) engine.focusGridTile(bestWind.x, bestWind.y, 11.6, "#fde047");
    showToast("💨 已拉近至山脊最佳黄金风口：直接点击箭头位置建造即可触发 +¥25万 选址暴击！", true);
  } else if (m.id === "m3_loss") {
    engine.setOverlay("loss", true);
    updateLayerButtons("loss");
    setTool("inspect");
    const hotLine = [...st.lines].filter((l) => !l.tripped).sort((a, b) => (b.loss_kw || 0) - (a.loss_kw || 0))[0];
    if (hotLine) {
      cityApp.selectedLineId = hotLine.id;
      cityApp.selectedNodeId = null;
      engine.selectedLineId = hotLine.id;
      engine.focusLine(hotLine.id, 11.4, "#f59e0b");
      renderInspector();
      showToast(`🔥 已拉近特写至高损耗线路 ${hotLine.id}，点右侧即可升级 35kV 或双分裂导线！`, true);
    }
  } else if (m.id === "m4_storage") {
    setTool("bess");
    const sub = st.nodes.find((n) => n.btype === "substation");
    if (sub && engine) engine.focusGridTile(sub.x, sub.y, 12.2, "#34d399");
    showToast("🔋 已选中储能电站：建议建在变电站/东城负荷区旁就地削峰、缓解跨河线压力！", true);
  } else if (m.id === "m5_upgrade") {
    setTool("inspect");
    const plant = st.nodes.find((n) => ["gt", "hydro", "wind", "pv", "bess"].includes(n.btype) && (n.level || 1) < 2);
    if (plant) {
      cityApp.selectedNodeId = plant.id;
      cityApp.selectedLineId = null;
      engine.selectedNodeId = plant.id;
      engine.focusGridTile(plant.x, plant.y, 11.0, "#fbbf24");
      renderInspector();
      showToast(`★ 已特写选中「${plant.label}」，点右侧「立即技改升至 Lv.2」完成增效升级！`, true);
    }
  }
}

function setPureView(flag) {
  cityApp.pureView = !!flag;
  document.body.classList.toggle("pure-view", cityApp.pureView);
  const exitBtn = document.getElementById("pure-view-exit");
  if (exitBtn) exitBtn.classList.toggle("hidden", !cityApp.pureView);
  if (cityApp.pureView) closeAllPopovers();
}

function updateUI(state) {
  cityApp.state = state;
  engine.setState(state);

  // 双模式同步（兼容不含 state.game 的 Python 后端服务）
  const hasGame = !!state.game;
  const mode = hasGame && state.app_mode === "game" ? "game" : "pro";
  document.body.classList.toggle("mode-game", mode === "game");
  document.body.classList.toggle("mode-pro", mode !== "game");

  const modeTag = document.getElementById("topbar-mode-tag");
  if (modeTag) modeTag.textContent = mode === "game" ? "🎮 经营" : "🔬 专业";

  const s = state.sim;
  if (hasGame) {
    const g = state.game;
    const dayNumEl = document.getElementById("game-day-num");
    if (dayNumEl) dayNumEl.textContent = g.endless_mode ? `♾️ Day ${g.day}` : `Day ${g.day}/${g.target_days}`;
    const dayOniEl = document.getElementById("game-day-oni");
    if (dayOniEl) dayOniEl.textContent = `+${s.oni.toFixed(1)}℃`;

    const cashPill = document.getElementById("game-cash-pill");
    const cashValEl = document.getElementById("game-cash-val");
    const cfEl = document.getElementById("game-cashflow-val");
    if (cashValEl) cashValEl.textContent = `¥${g.cash_wan.toFixed(1)}万`;
    if (cfEl) {
      cfEl.textContent = `${g.cashflow_per_hr >= 0 ? "+" : ""}${g.cashflow_per_hr.toFixed(1)}/h`;
      cfEl.classList.toggle("neg", g.cashflow_per_hr < 0);
    }
    if (cashPill) cashPill.classList.toggle("low-cash", g.cash_wan < 50);

    // 金钱变动飘字反馈（在非开始界面状态下触发）
    if (mode === "game" && !document.body.classList.contains("on-title")) {
      if (cityApp.lastCashShown !== null) {
        const diff = g.cash_wan - cityApp.lastCashShown;
        // 大额单笔收支(>=2万)立即飘字，小额持续电费收入每累计满 >=3.5万飘一次不刷屏
        if (Math.abs(diff) >= 3.5 || (diff <= -5.0)) {
          spawnCashDelta(diff);
          cityApp.lastCashShown = g.cash_wan;
        }
      } else {
        cityApp.lastCashShown = g.cash_wan;
      }
    } else {
      cityApp.lastCashShown = g.cash_wan;
    }

    const touEl = document.getElementById("hud-tou");
    if (touEl) {
      touEl.textContent = `¥${g.tou_price.toFixed(2)}`;
      touEl.className = `mono ${g.tou_price >= 1.4 ? "accent-red" : g.tou_price >= 1.0 ? "accent-amber" : "accent-cyan"}`;
    }

    const gmTitle = document.getElementById("game-mission-title");
    const gmBrief = document.getElementById("game-mission-brief");
    if (gmTitle) gmTitle.textContent = g.day_title;
    if (gmBrief) gmBrief.textContent = g.day_brief;

    const realSel = document.getElementById("realism-select");
    if (realSel && realSel.options.length === 0 && state.realism_tiers) {
      realSel.innerHTML = state.realism_tiers
        .map((r) => `<option value="${r.id}">${r.name}</option>`)
        .join("");
    }
    if (realSel) realSel.value = g.realism;

    // 底部建造栏：在游戏模式下同步科技解锁锁标志 + 现金不足标暗 + 休闲保电隐藏无功
    const hideReactive = mode === "game" && g.realism === "casual";
    const bUnlocks = g.unlocks ? g.unlocks.buildings : null;
    document.querySelectorAll(".tool-btn").forEach((btn) => {
      const t = btn.dataset.tool;
      if (t === "capacitor" || t === "reactor") {
        btn.classList.toggle("hidden", hideReactive);
      }
      const isLocked = mode === "game" && bUnlocks && bUnlocks[t] === false;
      btn.classList.toggle("locked-tech", !!isLocked);
      const meta = state.catalog && state.catalog[t];
      if (!isLocked && mode === "game" && meta && meta.capex_wan > 0) {
        btn.classList.toggle("unaffordable", meta.capex_wan > g.cash_wan);
      } else {
        btn.classList.remove("unaffordable");
      }
    });
    if (hideReactive && engine && (engine.tool === "capacitor" || engine.tool === "reactor")) {
      setTool("inspect");
    }

    // 渲染游戏模式极简任务链卡
    const m = g.mission;
    const mCard = document.getElementById("mission-card");
    if (mCard && m) {
      const tierName = g.unlocks ? g.unlocks.tier_name : "";
      document.getElementById("mc-step-tag").textContent = `目标 ${m.index + 1}/${m.total} · ${tierName}`;
      document.getElementById("mc-reward-tag").textContent = `🎁 +¥${m.reward_wan}万`;
      document.getElementById("mc-title").textContent = m.title;
      document.getElementById("mc-desc").textContent = m.desc;
      const pct = Math.min(100, Math.round((m.cur / Math.max(1, m.target)) * 100));
      document.getElementById("mc-prog-fill").style.width = `${pct}%`;
      document.getElementById("mc-prog-num").textContent = `${m.cur}/${m.target}`;
      const actBtn = document.getElementById("mc-action-btn");
      if (actBtn) {
        actBtn.classList.toggle("hidden", !m.action_hint);
        actBtn.textContent = `📍 ${m.action_hint}`;
      }
      const unRow = document.getElementById("mc-unlock-row");
      if (unRow) {
        unRow.classList.toggle("hidden", !m.unlock_text);
        unRow.textContent = `🔓 完成后解锁：${m.unlock_text}`;
      }
    }

    // 响应任务完成/科技解锁喜报横幅与和弦音
    if (mode === "game" && g.last_game_event && g.last_game_event.seq > cityApp.lastEventSeqSeen) {
      cityApp.lastEventSeqSeen = g.last_game_event.seq;
      const ev = g.last_game_event;
      if (ev.kind === "mission_done") {
        const sub = ev.unlock_text
          ? `获得赏金 +¥${ev.reward_wan}万 · 解锁【${ev.tier_name}】：${ev.unlock_text}`
          : `获得任务赏金 +¥${ev.reward_wan}万！`;
        showUnlockBanner(ev.title, sub);
        if (window.gridSfx) window.gridSfx.playChime(true);
      }
    }

    // 检查是否触发每日财务结算 / Day 7 通关 / 破产弹窗
    if (mode === "game" && (g.game_over || g.pending_day_report)) {
      setPlaying(false);
      const key = g.game_over
        ? `over_${g.game_over.reason}_${g.day}`
        : `rep_${g.pending_day_report.day}`;
      if (cityApp.reportShownKey !== key) {
        cityApp.reportShownKey = key;
        openDayReportModal(state);
      }
    } else {
      cityApp.reportShownKey = null;
    }
  }

  document.getElementById("city-clock").textContent = s.time_str;
  document.getElementById("city-freq-val").textContent = s.frequency_hz.toFixed(2);
  document.getElementById("city-h-val").textContent = `H=${s.h_eff_s.toFixed(1)}s`;
  document.getElementById("city-oni-slider").value = s.oni.toFixed(1);
  document.getElementById("city-oni-val").textContent = `+${s.oni.toFixed(1)}℃`;

  const fBadge = document.getElementById("city-freq-badge");
  fBadge.className = `freq-badge ${s.status === "CRITICAL" ? "critical" : s.status === "WARNING" ? "warning" : ""}`;

  // 全网电压区间表头
  const vBadge = document.getElementById("city-volt-badge");
  document.getElementById("city-volt-val").textContent = `${s.v_min_pu.toFixed(2)}~${s.v_max_pu.toFixed(2)}`;
  vBadge.className = `volt-badge ${s.high_v_nodes > 0 ? "high" : s.low_v_nodes > 0 ? "low" : ""}`;

  const sPill = document.getElementById("city-status-pill");
  sPill.className = `status-pill ${s.status.toLowerCase()}`;
  document.getElementById("city-status-text").textContent =
    s.status === "CRITICAL"
      ? "停电/跳闸告警"
      : s.high_v_nodes > 0
        ? "母线过电压预警"
        : s.low_v_nodes > 0
          ? "母线欠电压预警"
          : s.status === "WARNING"
            ? "重载/频率预警"
            : "运行正常";

  // 左上气象
  document.getElementById("hud-temp").textContent = `${s.temperature_c.toFixed(1)}℃`;
  document.getElementById("hud-wind").textContent = `${s.wind_speed_ms.toFixed(1)} m/s`;
  document.getElementById("hud-solar").textContent = `${Math.round(s.solar_factor * 100)}%`;
  const regMap = { wet: "涨水", normal: "平水", dry: "枯水" };
  document.getElementById("hud-hydro").textContent = `${regMap[s.effective_hydro_regime] || ""} ${Math.round(s.drought_factor * 100)}%`;

  // 右侧总览
  document.getElementById("hud-capex").textContent = `基建 ¥${s.total_capex_wan}万`;
  const solverEl = document.getElementById("hud-solver-chip");
  if (solverEl && s.pf_solver) {
    if (s.pf_solver === "AC-NR") {
      solverEl.textContent = s.ac_converged ? `AC-NR(${s.ac_iters}次)` : `AC发散/UVLS`;
      solverEl.style.color = s.ac_converged ? "#a7f3d0" : "#fca5a5";
    } else {
      solverEl.textContent = "FDLF+线损";
      solverEl.style.color = "#bae6fd";
    }
  }
  const lossEl = document.getElementById("hud-loss");
  if (lossEl) {
    const lk = s.total_loss_kw || 0;
    const lp = s.loss_rate_pct || 0;
    lossEl.textContent = `${lk.toFixed(1)}kW (${lp.toFixed(1)}%)`;
    lossEl.className = `mono ${lp >= 7.0 ? "accent-red" : lp >= 4.5 ? "accent-amber" : "accent-green"}`;
  }
  document.getElementById("hud-gen").textContent = `${s.total_gen_kw.toFixed(0)} kW`;
  document.getElementById("hud-demand").textContent = `${s.total_demand_kw.toFixed(0)} kW`;
  const ratio = s.total_demand_kw > 1 ? Math.min(100, (s.total_gen_kw / s.total_demand_kw) * 100) : 100;
  document.getElementById("hud-supply-fill").style.width = `${ratio.toFixed(1)}%`;

  document.getElementById("hud-blackout").textContent = `${s.blackout_zones} 处`;
  document.getElementById("mk-blackout").classList.toggle("alert", s.blackout_zones > 0);
  document.getElementById("hud-lines-alert").textContent = `${s.overloaded_lines} / ${s.tripped_lines}`;
  document.getElementById("mk-lines").classList.toggle("alert", s.tripped_lines > 0 || s.overloaded_lines > 0);
  document.getElementById("hud-volt-alert").textContent = `${s.low_v_nodes} / ${s.high_v_nodes}`;
  document.getElementById("mk-voltage").classList.toggle("alert", s.low_v_nodes > 0 || s.high_v_nodes > 0);
  document.getElementById("hud-q-comp").textContent = `+${Math.round(s.total_q_cap_kvar)} / ${Math.round(s.total_q_reac_kvar)}`;

  document.querySelectorAll(".as-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === s.controller_mode);
  });

  // 快讯日志 + 折叠时 1 行最新快讯预览
  const evs = state.events_log || [];
  const logEl = document.getElementById("city-log-list");
  logEl.innerHTML = evs
    .slice(0, 12)
    .map((e) => `<div class="cl-row ${e.level}"><span class="cl-t">[${e.time}]</span>${e.msg}</div>`)
    .join("");
  const latestChip = document.getElementById("log-latest-chip");
  if (latestChip) {
    latestChip.textContent = evs.length ? evs[0].msg : "等待调度事件...";
  }

  const presetSel = document.getElementById("terrain-preset-select");
  if (presetSel && presetSel.options.length === 0 && state.terrain_presets) {
    presetSel.innerHTML = state.terrain_presets
      .map((p) => `<option value="${p.id}">${p.name}</option>`)
      .join("");
  }
  if (presetSel) presetSel.value = state.terrain_preset;

  const sizeSel = document.getElementById("map-size-select");
  if (sizeSel && sizeSel.options.length === 0 && state.map_sizes) {
    sizeSel.innerHTML = state.map_sizes
      .map((m) => `<option value="${m.id}">${m.name}</option>`)
      .join("");
  }
  if (sizeSel && state.map_size_id && state.map_size_id !== "custom") {
    sizeSel.value = state.map_size_id;
  }

  const seasonSel = document.getElementById("season-select");
  if (seasonSel && seasonSel.options.length === 0 && state.seasons) {
    seasonSel.innerHTML = state.seasons
      .map((se) => `<option value="${se.id}">${se.name}</option>`)
      .join("");
  }
  if (seasonSel) seasonSel.value = s.season;

  const hydroSel = document.getElementById("hydro-regime-select");
  if (hydroSel && hydroSel.options.length === 0 && state.hydro_regimes) {
    hydroSel.innerHTML = state.hydro_regimes
      .map((hr) => `<option value="${hr.id}">${hr.name}</option>`)
      .join("");
  }
  if (hydroSel) hydroSel.value = s.hydro_regime;

  const modeSel = document.getElementById("opmode-select");
  if (modeSel && modeSel.options.length === 0 && state.op_modes) {
    modeSel.innerHTML = state.op_modes
      .map((m) => `<option value="${m.id}">${m.name}</option>`)
      .join("");
  }
  if (modeSel) modeSel.value = s.op_mode;

  drawMiniFreq(state.freq_history);
  renderInspector();
  if (tutorial) tutorial.updateAdvisor(state);
  updateMissionUiArrows();
}

async function sendNodeControl(nodeId, payload) {
  const res = await apiPost("/api/city/node/control", { node_id: nodeId, ...payload });
  if (res.ok) {
    updateUI(res.state);
    if (tutorial) {
      if (payload.unit_role) tutorial.notifyAction("unit_role");
      tutorial.notifyAction("node_control");
    }
  }
}

async function upgradeNode(nodeId) {
  const res = await apiPost("/api/city/node/upgrade", { node_id: nodeId });
  if (!res.ok) {
    showToast(res.error || "无法技改升级");
    return;
  }
  updateUI(res.state);
  if (window.gridSfx) window.gridSfx.playChime(false);
  showToast(`★ 技改升级至 Lv.2 完成${res.cost_wan ? `（花费 ¥${res.cost_wan}万）` : ""}！`, true);
}

async function switchAppMode(mode) {
  setPlaying(false);
  const st = await apiPost("/api/city/game/mode", { mode });
  document.getElementById("day-report-modal").classList.add("hidden");
  updateUI(st);
  showToast(
    mode === "game"
      ? "🎮 已进入【游戏经营模式】：预算实扣 + 7 天厄尔尼诺逐步升级挑战！"
      : "🔬 已进入【专业研究模式】：无限资金自由实验，开放四季/运行方式/灾难注入！",
    true
  );
}

// ==================== 游戏模式：新开局配置弹窗 & 每日财务结算弹窗 ====================
function renderNewGameOptions() {
  const st = cityApp.state;
  if (!st || !st.city_scales) return;
  const ch = cityApp.setupChoice;

  const renderGroup = (containerId, items, key) => {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = items
      .map((it) => `
        <button class="opt-card ${ch[key] === it.id ? "selected" : ""}" data-key="${key}" data-val="${it.id}">
          <strong>${it.name}</strong>
          <span>${it.desc}</span>
        </button>
      `)
      .join("");
    el.querySelectorAll(".opt-card").forEach((btn) => {
      btn.onclick = () => {
        cityApp.setupChoice[btn.dataset.key] = btn.dataset.val;
        renderNewGameOptions();
      };
    });
  };

  renderGroup("setup-scales", st.city_scales, "city_scale");
  renderGroup("setup-diffs", st.difficulties, "difficulty");
  renderGroup("setup-realisms", st.realism_tiers, "realism");
  renderGroup("setup-terrains", st.terrain_presets, "terrain_preset");

  const sc = st.city_scales.find((x) => x.id === ch.city_scale) || st.city_scales[1];
  const df = st.difficulties.find((x) => x.id === ch.difficulty) || st.difficulties[1];
  const estCash = Math.round(sc.base_cash_wan * df.cash_mult);
  const sumEl = document.getElementById("setup-summary");
  if (sumEl) {
    sumEl.textContent = `预计启动资金：¥${estCash}万 · ${sc.load_count} 座随机城市负荷区 · 7 天经营大考`;
  }
}

function openNewGameModal() {
  setPlaying(false);
  if (cityApp.state && cityApp.state.game) {
    cityApp.setupChoice.city_scale = cityApp.state.game.city_scale || "city";
    cityApp.setupChoice.difficulty = cityApp.state.game.difficulty || "normal";
    cityApp.setupChoice.realism = cityApp.state.game.realism || "standard";
    cityApp.setupChoice.terrain_preset = cityApp.state.terrain_preset || "canyon_hydro";
  }
  renderNewGameOptions();
  document.getElementById("new-game-modal").classList.remove("hidden");
}

async function startNewGameFromModal() {
  setPlaying(false);
  const st = await apiPost("/api/city/game/start", { ...cityApp.setupChoice });
  cityApp.selectedNodeId = null;
  cityApp.selectedLineId = null;
  cityApp.selectedTileCoord = null;
  cityApp.reportShownKey = null;
  document.getElementById("new-game-modal").classList.add("hidden");
  document.getElementById("day-report-modal").classList.add("hidden");
  updateUI(st);
  await stepCity(1);
  showToast("🎮 新局已开启！点击「▶ 开始风暴」推进第 1 天经营！", true);
}

function openDayReportModal(state) {
  const g = state.game;
  if (!g) return;
  const modal = document.getElementById("day-report-modal");
  const banner = document.getElementById("report-banner");
  const ledger = document.getElementById("report-ledger");
  const forecast = document.getElementById("report-forecast");
  const actions = document.getElementById("report-actions");

  if (g.game_over && g.game_over.reason === "bankrupt") {
    banner.className = "report-banner bankrupt";
    banner.innerHTML = `<h2>💥 电网公司破产清算（Day ${g.game_over.day}）</h2><p>${g.game_over.msg}</p>`;
    ledger.innerHTML = `
      <div class="report-row"><span>期末现金余额</span><strong class="mono accent-red">¥${g.game_over.cash_wan.toFixed(1)}万</strong></div>
      <div class="report-row"><span>累计停电电量</span><strong class="mono accent-amber">${g.game_over.total_shed_kwh.toFixed(1)} kWh</strong></div>
    `;
    forecast.innerHTML = `💡 <strong>复盘建议：</strong>前期优先把跨河主干线升级双回线、在午晚高峰前配置储能/绿电降低燃机气耗，避免医院长期停电触发 2.5 倍违约金。`;
    actions.innerHTML = `
      <button id="rep-btn-pro" class="btn btn-ghost">🔬 转入专业模式研究当前电网</button>
      <button id="rep-btn-restart" class="btn btn-gold">🆕 调整配置重新开局</button>
    `;
    modal.classList.remove("hidden");
  if (window.gridSfx) window.gridSfx.playChime(isWin);
    document.getElementById("rep-btn-pro").onclick = () => switchAppMode("pro");
    document.getElementById("rep-btn-restart").onclick = () => {
      modal.classList.add("hidden");
      openNewGameModal();
    };
    return;
  }

  const r = g.pending_day_report;
  if (!r) return;
  const isWin = r.is_final_victory;
  banner.className = `report-banner ${isWin ? "victory" : ""}`;
  banner.innerHTML = isWin
    ? `<h2>🏆 恭喜通关！挺过 7 天超强厄尔尼诺大考</h2><p>${(g.game_over && g.game_over.msg) || "你成功稳住了整座城市的频率与供电安全！"}</p>`
    : `<h2>📊 Day ${r.day} 电网经营日结报表</h2><p>24 小时供电周期已结束，可在下方核对本日营收与违约情况，调整布局后进入次日！</p>`;

  ledger.innerHTML = `
    <div class="report-row"><span>⚡ 分时上网售电收入</span><strong class="mono accent-green">+¥${r.revenue_wan.toFixed(1)}万</strong></div>
    <div class="report-row"><span>🔥 燃机气耗与设备运维</span><strong class="mono accent-amber">-¥${r.fuel_om_wan.toFixed(1)}万</strong></div>
    <div class="report-row"><span>📉 输电线损（${(r.loss_kwh || 0).toFixed(0)} kWh · 综合网损率 ${(r.loss_rate_pct || 0).toFixed(1)}%）</span><strong class="mono ${(r.loss_rate_pct || 0) >= 6.5 ? "accent-red" : "accent-amber"}">-¥${(r.loss_wan || 0).toFixed(1)}万</strong></div>
    <div class="report-row"><span>🚨 停电与电能质量违约金</span><strong class="mono ${r.penalty_wan > 0.1 ? "accent-red" : ""}">-¥${r.penalty_wan.toFixed(1)}万</strong></div>
    <div class="report-row total"><span>💰 当日经营净利</span><strong class="mono ${r.net_profit_wan >= 0 ? "accent-green" : "accent-red"}">${r.net_profit_wan >= 0 ? "+" : ""}¥${r.net_profit_wan.toFixed(1)}万</strong></div>
    <div class="report-row"><span>🏦 当前账面可用现金</span><strong class="mono accent-cyan">¥${r.cash_wan.toFixed(1)}万</strong></div>
    <div class="report-row"><span>🌿 当日清洁绿电占比 / 停电电量</span><strong class="mono">${r.green_pct}% / ${r.shed_kwh} kWh</strong></div>
  `;

  forecast.innerHTML = `🌤 <strong>次日气象预警：</strong>${r.next_brief}`;
  actions.innerHTML = isWin
    ? `
      <button id="rep-btn-new" class="btn btn-ghost">🆕 开启更高难度新局</button>
      <button id="rep-btn-next" class="btn btn-gold">♾️ 进入无尽四季经营</button>
    `
    : `
      <button id="rep-btn-next" class="btn btn-primary">▶ 进入第 ${r.day + 1} 天经营</button>
    `;

  modal.classList.remove("hidden");
  if (window.gridSfx) window.gridSfx.playChime(isWin);
  const newBtn = document.getElementById("rep-btn-new");
  if (newBtn) {
    newBtn.onclick = () => {
      modal.classList.add("hidden");
      openNewGameModal();
    };
  }
  document.getElementById("rep-btn-next").onclick = async () => {
    const st = await apiPost("/api/city/game/next_day");
    modal.classList.add("hidden");
    cityApp.reportShownKey = null;
    updateUI(st);
    showToast(`📅 第 ${st.game.day} 天开始！可在暂停状态下扩建或技改，再点「▶ 开始风暴」`, true);
  };
}

// ==================== 布局蓝图本地存档与 JSON 导入导出 ====================
function renderSavesList(saves) {
  const listEl = document.getElementById("saves-list");
  if (!saves || saves.length === 0) {
    listEl.innerHTML = `<div class="save-empty">还没有保存的布局蓝图。输入名称点击「💾 保存当前布局」，或点击「📥 导入 JSON」载入蓝图！</div>`;
    return;
  }
  listEl.innerHTML = saves
    .map((sv) => `
      <div class="save-item">
        <div class="save-info">
          <div class="save-title-row">
            <span class="save-title">${sv.name}</span>
            <span class="save-time mono">${sv.saved_at}</span>
          </div>
          <div class="save-meta">
            <span class="save-badge">${sv.terrain_name}</span>
            <span class="save-badge mono">面积 ${sv.area_km2} km² (${sv.cols}×${sv.rows})</span>
            <span class="save-badge mono">基建 ¥${sv.total_capex_wan}万</span>
          </div>
        </div>
        <div class="save-actions">
          <button class="btn btn-sm btn-green" data-load-id="${sv.id}">📂 读取</button>
          ${window.OFFLINE_GRID_API
            ? `<button class="btn btn-sm btn-ghost" data-export-id="${sv.id}" data-export-name="${sv.name}">📤 导出</button>`
            : `<a class="btn btn-sm btn-ghost" style="text-decoration:none" href="/api/city/saves/${sv.id}/export" download="${sv.name}.json">📤 导出</a>`}
          <button class="btn btn-sm btn-red" data-del-id="${sv.id}">🗑</button>
        </div>
      </div>
    `)
    .join("");

  listEl.querySelectorAll("[data-load-id]").forEach((btn) => {
    btn.onclick = async () => {
      setPlaying(false);
      const res = await apiPost(`/api/city/saves/${btn.dataset.loadId}/load`);
      if (!res.ok) {
        showToast(res.error || "读取存档失败");
        return;
      }
      cityApp.selectedNodeId = null;
      cityApp.selectedLineId = null;
      cityApp.selectedTileCoord = null;
      updateUI(res.state);
      document.getElementById("saves-modal").classList.add("hidden");
      showToast("📂 蓝图已载入并重置到 00:00！", true);
    };
  });

  listEl.querySelectorAll("[data-export-id]").forEach((btn) => {
    btn.onclick = () => {
      if (window.OFFLINE_GRID_API) {
        window.OFFLINE_GRID_API.exportJsonFile(btn.dataset.exportId, btn.dataset.exportName);
      }
    };
  });

  listEl.querySelectorAll("[data-del-id]").forEach((btn) => {
    btn.onclick = async () => {
      const res = await apiDelete(`/api/city/saves/${btn.dataset.delId}`);
      if (res.ok) {
        renderSavesList(res.saves);
        showToast("已删除该存档", true);
      }
    };
  });
}

async function openSavesModal() {
  setPlaying(false);
  document.getElementById("saves-modal").classList.remove("hidden");
  const inp = document.getElementById("save-name-input");
  if (cityApp.state && !inp.value.trim()) {
    inp.placeholder = `例如：${cityApp.state.area_km2}km² 环网保电布局`;
  }
  const data = await apiGet("/api/city/saves");
  renderSavesList(data.saves);
}

function updateLayerButtons(mode) {
  document.querySelectorAll(".layer-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.layer === mode);
  });
}

function isCompactPhoneLandscape() {
  return window.innerHeight <= 540 || (window.innerWidth <= 920 && window.innerWidth > window.innerHeight);
}

function isTouchCapable() {
  return ("ontouchstart" in window) || (navigator.maxTouchPoints > 0) || isCompactPhoneLandscape();
}

function setRightPanelCollapsed(flag) {
  const panel = document.getElementById("hud-right");
  const btn = document.getElementById("btn-right-collapse");
  if (!panel || !btn) return;
  panel.classList.toggle("collapsed", !!flag);
  btn.textContent = flag ? "❮" : "❯";
}

function syncMobileLandscapeDefaults() {
  const compact = isCompactPhoneLandscape();
  const mc = document.getElementById("mission-card");
  const mcBtn = document.getElementById("mc-toggle-btn");
  if (compact) {
    setRightPanelCollapsed(true);
    if (mc) mc.classList.add("compact");
    if (mcBtn) mcBtn.textContent = "▸";
  } else {
    if (mc) mc.classList.remove("compact");
    if (mcBtn) mcBtn.textContent = "▾";
  }
}

async function tryLockLandscape() {
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement && isCompactPhoneLandscape()) {
      await document.documentElement.requestFullscreen().catch(() => {});
    }
    if (screen.orientation && screen.orientation.lock) {
      await screen.orientation.lock("landscape");
    }
  } catch {
    // iOS Safari 等系统禁止网页强制旋转时自动降级到 CSS 旋转引导遮罩
  }
}

function renderTouchConfirmBar(info) {
  const bar = document.getElementById("touch-confirm-bar");
  const titleEl = document.getElementById("tcb-title");
  const subEl = document.getElementById("tcb-sub");
  const okBtn = document.getElementById("btn-tcb-ok");
  if (!bar) return;
  if (!info) {
    bar.classList.add("hidden");
    return;
  }
  titleEl.textContent = info.title || "选址确认";
  subEl.textContent = info.sub || "";
  okBtn.textContent = info.btnLabel || "✅ 确认";
  okBtn.disabled = !info.canConfirm;
  bar.classList.remove("hidden");
}

function setTool(tool) {
  if (cityApp.state && cityApp.state.app_mode === "game" && cityApp.state.game && cityApp.state.game.unlocks) {
    const bUnlocks = cityApp.state.game.unlocks.buildings;
    if (bUnlocks && bUnlocks[tool] === false) {
      const nm = (cityApp.state.catalog[tool] || {}).name || tool;
      showToast(`🔒 「${nm}」尚未解锁！完成左上角当前任务链即可按电力发展阶段逐步解锁！`);
      return;
    }
  }
  engine.setTool(tool);
  document.querySelectorAll(".tool-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tool === tool);
  });
  const cancelBtn = document.getElementById("btn-touch-cancel-tool");
  if (cancelBtn) {
    const showCancel = tool !== "inspect" && (isTouchCapable() || (engine && engine.isTouchActive));
    cancelBtn.classList.toggle("hidden", !showCancel);
    if (showCancel) {
      const toolLabel = tool === "line" ? "拉电线" : tool === "demolish" ? "拆除" : ((cityApp.state && cityApp.state.catalog[tool] && cityApp.state.catalog[tool].name) || tool);
      cancelBtn.textContent = `✕ 退出「${toolLabel}」`;
    }
  }
  updateMissionUiArrows();
}

function setPlaying(flag) {
  cityApp.playing = flag;
  const btn = document.getElementById("btn-play");
  btn.textContent = flag ? "⏸ 暂停" : "▶ 开始风暴";
  btn.classList.toggle("playing", flag);

  if (cityApp.timerId) {
    clearInterval(cityApp.timerId);
    cityApp.timerId = null;
  }
  if (flag) {
    if (tutorial) tutorial.notifyAction("play");
    const ms = cityApp.speedLevel === 5 ? 140 : cityApp.speedLevel === 2 ? 320 : 650;
    cityApp.timerId = setInterval(() => {
      if (!cityApp.busy) stepCity(1);
    }, ms);
  }
}

async function stepCity(n = 1) {
  if (cityApp.busy) return;
  cityApp.busy = true;
  try {
    const st = await apiPost("/api/city/step", { n_steps: n });
    updateUI(st);
    if (st.sim.done) {
      setPlaying(false);
      if (st.app_mode !== "game") {
        showToast("✅ 24 小时厄尔尼诺大考完成！可调整电网布局或点击「重置时间」再战！", true);
      }
    }
  } finally {
    cityApp.busy = false;
  }
}

async function buildNode(x, y, btype) {
  const res = await apiPost("/api/city/build", { x, y, btype });
  if (!res.ok) {
    showToast(res.error || "无法建造");
    return;
  }
  updateUI(res.state);
  if (window.gridSfx) window.gridSfx.playBreaker(true);
  if (tutorial) tutorial.notifyAction("build");
  showToast(`已建造 ${res.state.catalog[btype].name}，记得用「⚡拉电线」接入电网！`, true);
}

async function demolishNode(x, y) {
  const res = await apiPost("/api/city/demolish", { x, y });
  if (!res.ok) {
    showToast(res.error || "无法拆除");
    return;
  }
  cityApp.selectedNodeId = null;
  if (window.gridSfx) window.gridSfx.playBreaker(false);
  updateUI(res.state);
}

async function addLine(u, v) {
  const res = await apiPost("/api/city/line/add", { u, v });
  if (!res.ok) {
    showToast(res.error || "连线失败");
    return;
  }
  updateUI(res.state);
  if (window.gridSfx) window.gridSfx.playBreaker(true);
  if (tutorial) tutorial.notifyAction(res.upgraded ? "upgrade_line" : "add_line");
  showToast(res.upgraded ? "已原地升级为 720kW 双回加强线！" : "输电线架设成功！", true);
}

async function demolishLine(lineId) {
  const res = await apiPost("/api/city/line/remove", { line_id: lineId });
  if (!res.ok) return;
  cityApp.selectedLineId = null;
  if (window.gridSfx) window.gridSfx.playBreaker(false);
  updateUI(res.state);
}

async function lineAction(lineId, action) {
  const res = await apiPost("/api/city/line/action", { line_id: lineId, action });
  if (!res.ok) {
    showToast(res.error || "操作失败");
    return;
  }
  updateUI(res.state);
  if (window.gridSfx) window.gridSfx.playBreaker(true);
  if (tutorial) tutorial.notifyAction(action === "repair" ? "repair_line" : "upgrade_line");
  const msgMap = {
    repair: "线路已抢修合闸！",
    upgrade: "线路已升级为双回加强线（电阻 -50%）！",
    bundle: "线路已完成双分裂导线改造（电阻 -42%、电抗 -28%）！",
    stepup35: "线路已升压至 35kV 主干线（线损暴降 ~86%）！",
  };
  showToast(msgMap[action] || "线路改造完成！", true);
}

function bindUI() {
  const btnModeGame = document.getElementById("btn-mode-game");
  if (btnModeGame) btnModeGame.addEventListener("click", () => switchAppMode("game"));
  const btnModePro = document.getElementById("btn-mode-pro");
  if (btnModePro) btnModePro.addEventListener("click", () => switchAppMode("pro"));
  const btnNewGame = document.getElementById("btn-new-game");
  if (btnNewGame) btnNewGame.addEventListener("click", openNewGameModal);
  const ngClose = document.getElementById("new-game-close");
  if (ngClose) ngClose.addEventListener("click", () => document.getElementById("new-game-modal").classList.add("hidden"));
  const btnStartNG = document.getElementById("btn-start-new-game");
  if (btnStartNG) btnStartNG.addEventListener("click", startNewGameFromModal);
  const realSel = document.getElementById("realism-select");
  if (realSel) {
    realSel.addEventListener("change", async (e) => {
      const st = await apiPost("/api/city/config", { realism: e.target.value });
      updateUI(st);
      showToast(`已切换电气硬核度 -> ${e.target.options[e.target.selectedIndex].text}`, true);
    });
  }

  document.querySelectorAll(".tool-btn").forEach((btn) => {
    btn.addEventListener("click", () => setTool(btn.dataset.tool));
  });

  document.getElementById("btn-play").addEventListener("click", () => {
    if (cityApp.state && cityApp.state.game && cityApp.state.app_mode === "game" && (cityApp.state.game.pending_day_report || cityApp.state.game.game_over)) {
      openDayReportModal(cityApp.state);
      return;
    }
    if (cityApp.state && cityApp.state.sim.done) {
      apiPost("/api/city/preset", { preset: "reset_time" }).then((st) => {
        updateUI(st);
        setPlaying(true);
      });
    } else {
      setPlaying(!cityApp.playing);
    }
  });

  document.getElementById("btn-step").addEventListener("click", () => {
    setPlaying(false);
    if (tutorial) tutorial.notifyAction("step");
    stepCity(1);
  });

  document.getElementById("btn-speed").addEventListener("click", (e) => {
    const order = [1, 2, 5];
    cityApp.speedLevel = order[(order.indexOf(cityApp.speedLevel) + 1) % order.length];
    e.target.textContent = `${cityApp.speedLevel}x`;
    if (cityApp.playing) setPlaying(true);
  });

  document.getElementById("btn-reset-time").addEventListener("click", async () => {
    setPlaying(false);
    const st = await apiPost("/api/city/preset", { preset: "reset_time" });
    updateUI(st);
  });

  document.getElementById("btn-preset-default").addEventListener("click", async () => {
    setPlaying(false);
    const st = await apiPost("/api/city/preset", { preset: "default" });
    updateUI(st);
    showToast("已恢复默认示范城市微电网！", true);
  });

  document.getElementById("btn-preset-clear").addEventListener("click", async () => {
    setPlaying(false);
    const st = await apiPost("/api/city/preset", { preset: "clear" });
    updateUI(st);
    showToast("已清空电厂与线路，开始从零自由建网！", true);
  });

  document.querySelectorAll(".disaster-pill").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const st = await apiPost("/api/city/disaster", { kind: btn.dataset.disaster });
      updateUI(st);
    });
  });

  document.querySelectorAll(".as-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const st = await apiPost("/api/city/config", { controller_mode: btn.dataset.mode });
      updateUI(st);
    });
  });

  const oniSlider = document.getElementById("city-oni-slider");
  oniSlider.addEventListener("input", (e) => {
    document.getElementById("city-oni-val").textContent = `+${parseFloat(e.target.value).toFixed(1)}℃`;
  });
  oniSlider.addEventListener("change", async (e) => {
    const st = await apiPost("/api/city/config", { oni: parseFloat(e.target.value) });
    updateUI(st);
  });

  // 地形地貌、地图面积与随机种子生成
  document.getElementById("terrain-preset-select").addEventListener("change", async (e) => {
    setPlaying(false);
    const st = await apiPost("/api/city/terrain", {
      preset: e.target.value,
      map_size_id: cityApp.state.map_size_id,
      seed: Math.floor(Math.random() * 9000) + 100,
    });
    cityApp.selectedNodeId = null;
    cityApp.selectedLineId = null;
    cityApp.selectedTileCoord = null;
    updateUI(st);
    await stepCity(1);
    showToast("已切换 3D 地形地貌并自动适配初始微电网！", true);
  });

  document.getElementById("map-size-select").addEventListener("change", async (e) => {
    setPlaying(false);
    const st = await apiPost("/api/city/terrain", {
      preset: cityApp.state.terrain_preset,
      map_size_id: e.target.value,
      seed: cityApp.state.terrain_seed,
    });
    cityApp.selectedNodeId = null;
    cityApp.selectedLineId = null;
    cityApp.selectedTileCoord = null;
    updateUI(st);
    await stepCity(1);
    showToast(`已切换地图面积为 ${st.area_km2} km² (${st.cols}×${st.rows})！`, true);
  });

  document.getElementById("btn-random-terrain").addEventListener("click", async () => {
    setPlaying(false);
    const newSeed = Math.floor(Math.random() * 9000) + 100;
    const st = await apiPost("/api/city/terrain", {
      preset: cityApp.state.terrain_preset,
      map_size_id: cityApp.state.map_size_id,
      seed: newSeed,
    });
    cityApp.selectedNodeId = null;
    cityApp.selectedLineId = null;
    cityApp.selectedTileCoord = null;
    updateUI(st);
    await stepCity(1);
    showToast(`已随机生成新地形 (Seed #${newSeed})！`, true);
  });

  // 蓝图存档弹窗控制
  document.getElementById("btn-saves").addEventListener("click", openSavesModal);
  document.getElementById("saves-close").addEventListener("click", () => {
    document.getElementById("saves-modal").classList.add("hidden");
  });
  document.getElementById("btn-save-now").addEventListener("click", async () => {
    const inp = document.getElementById("save-name-input");
    const name = inp.value.trim() || `电网蓝图 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
    const res = await apiPost("/api/city/saves", { name });
    if (res.ok) {
      inp.value = "";
      renderSavesList(res.saves);
      if (tutorial) tutorial.notifyAction("save_blueprint");
      showToast(`💾 已保存「${name}」到本地 saves/ 目录！`, true);
    }
  });
  document.getElementById("import-file-input").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bp = JSON.parse(text);
      const res = await apiPost("/api/city/saves/import", { blueprint: bp, save_to_disk: true });
      if (!res.ok) {
        showToast(res.error || "导入失败");
      } else {
        cityApp.selectedNodeId = null;
        cityApp.selectedLineId = null;
        cityApp.selectedTileCoord = null;
        updateUI(res.state);
        renderSavesList(res.saves);
        document.getElementById("saves-modal").classList.add("hidden");
        showToast(`📥 已成功导入蓝图「${bp.name || file.name}」！`, true);
      }
    } catch (err) {
      showToast(`JSON 文件解析失败：${err.message}`);
    } finally {
      e.target.value = "";
    }
  });

  // 资源信息图层与等高线开关
  document.querySelectorAll(".layer-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.layer;
      engine.setOverlay(mode, true);
      updateLayerButtons(mode);
      updateMissionUiArrows();
    });
  });

  document.getElementById("season-select").addEventListener("change", async (e) => {
    const st = await apiPost("/api/city/config", { season: e.target.value });
    updateUI(st);
    showToast(`已切换至 ${e.target.options[e.target.selectedIndex].text}！`, true);
  });

  document.getElementById("hydro-regime-select").addEventListener("change", async (e) => {
    const st = await apiPost("/api/city/config", { hydro_regime: e.target.value });
    updateUI(st);
    if (tutorial) tutorial.notifyAction("hydro_regime");
    const eff = st.sim.effective_hydro_regime;
    showToast(
      eff === "dry"
        ? "🏜 枯水期生效：自动转为【燃机扛基荷 + 水电低谷蓄水/尖峰调峰调频】！"
        : eff === "wet"
          ? "🌊 涨水期生效：自动转为【水电扛基荷满发防弃水 + 燃机担调峰】！"
          : "⚖ 平水期生效：水电与燃机均衡协同运行！",
      true
    );
  });

  document.getElementById("opmode-select").addEventListener("change", async (e) => {
    const mode = e.target.value;
    const st = await apiPost("/api/city/config", { op_mode: mode });
    updateUI(st);
    if (tutorial) tutorial.notifyAction("op_mode");
    // 切换最大/最小运行方式时自动切到电压视图，让用户一眼看到欠压/过压！
    if (mode !== "normal") {
      engine.setOverlay("voltage", true);
      updateLayerButtons("voltage");
      showToast(
        mode === "max_mode"
          ? "🔺 最大运行方式：重载导致末端电压跌落！请点击电容器投入 +Q 或抬升发电机励磁！"
          : "🔻 最小运行方式：轻载长线费兰蒂效应引发过电压！请投入并联电抗器 -Q 或发电机进相！",
        true
      );
    }
  });

  document.getElementById("btn-contours").addEventListener("click", (e) => {
    const active = e.target.classList.toggle("active");
    engine.setContours(active);
  });

  const btnCamReset = document.getElementById("btn-cam-reset");
  if (btnCamReset) {
    btnCamReset.addEventListener("click", () => {
      engine.centerCamera();
      showToast("🎥 已复位 3D 标准视角（右键拖拽或按 Q/E 可 360° 自由旋转）", true);
    });
  }

  const btnVfx = document.getElementById("btn-vfx-quality");
  if (btnVfx) {
    btnVfx.addEventListener("click", () => {
      const high = engine.toggleVfxQuality();
      btnVfx.textContent = high ? "✨ 画面特效：高画质" : "🍃 画面特效：省电模式";
      showToast(high ? "✨ 已开启高画质 3D 实时阴影与全天气粒子特效！" : "🍃 已切换至省电流畅模式（关闭阴影与密集天气粒子）", true);
    });
  }

  const btnSfx = document.getElementById("btn-sfx-toggle");
  if (btnSfx) {
    btnSfx.addEventListener("click", () => {
      if (!window.gridSfx) return;
      const on = window.gridSfx.toggle();
      btnSfx.textContent = on ? "🔊 调度音效：开启" : "🔇 调度音效：静音";
      showToast(on ? "🔊 已开启 Web Audio 实时电网调度音效" : "🔇 已静音", true);
    });
  }

  // ==================== 游戏开始界面 (Title Screen) 事件绑定 ====================
  const bindClick = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
  bindClick("btn-title-game-quick", () => { tryLockLandscape(); syncMobileLandscapeDefaults(); enterGameFromTitle("game"); });
  bindClick("btn-title-game-custom", () => { tryLockLandscape(); syncMobileLandscapeDefaults(); enterGameFromTitle("game_custom"); });
  bindClick("btn-title-pro", () => { tryLockLandscape(); syncMobileLandscapeDefaults(); enterGameFromTitle("pro"); });
  bindClick("btn-title-saves", () => {
    document.getElementById("title-screen").classList.add("hidden");
    document.body.classList.remove("on-title");
    if (engine) engine.setTitleOrbit(false);
    openSavesModal();
  });
  bindClick("btn-title-tour", () => {
    enterGameFromTitle("game");
    if (tutorial) tutorial.startTour(0);
  });
  bindClick("btn-title-manual", () => {
    if (tutorial) tutorial.openManual("flow");
  });
  bindClick("menu-back-title", returnToTitleScreen);
  bindClick("menu-pure-view", () => setPureView(true));
  bindClick("pure-view-exit", () => setPureView(false));
  bindClick("mc-action-btn", handleMissionGuideClick);

  // ==================== 悬浮折叠菜单 / 抽屉 / 右侧面板折叠 ====================
  const togglePopover = (popId, e) => {
    e.stopPropagation();
    const pop = document.getElementById(popId);
    if (!pop) return;
    const wasHidden = pop.classList.contains("hidden");
    closeAllPopovers();
    if (wasHidden) pop.classList.remove("hidden");
  };
  bindClick("btn-main-menu", (e) => togglePopover("main-menu-popover", e));
  bindClick("btn-env-drawer", (e) => togglePopover("env-drawer-popover", e));
  bindClick("btn-pro-tools", (e) => togglePopover("pro-tools-popover", e));
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".popover-anchor")) closeAllPopovers();
  });
  document.querySelectorAll("#main-menu-popover .pop-item").forEach((item) => {
    if (!["btn-vfx-quality", "btn-sfx-toggle", "btn-advisor-toggle"].includes(item.id)) {
      item.addEventListener("click", () => closeAllPopovers());
    }
  });

  bindClick("btn-right-collapse", () => {
    const panel = document.getElementById("hud-right");
    const btn = document.getElementById("btn-right-collapse");
    if (!panel || !btn) return;
    const collapsed = panel.classList.toggle("collapsed");
    btn.textContent = collapsed ? "❮" : "❯";
  });

  document.querySelectorAll("[data-collapse-target]").forEach((head) => {
    head.addEventListener("click", () => {
      const sec = document.getElementById(head.dataset.collapseTarget);
      if (!sec) return;
      const isCol = sec.classList.toggle("collapsed");
      const caret = head.querySelector(".sec-caret");
      if (caret) caret.textContent = isCol ? "▸" : "▾";
    });
  });

  // 移动端竖屏旋转尝试、任务卡折叠、触屏确认建造条 & 取消工具按钮绑定
  const lockBtn = document.getElementById("btn-try-lock-landscape");
  if (lockBtn) {
    lockBtn.addEventListener("click", async () => {
      try {
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen().catch(() => {});
        }
        if (screen.orientation && screen.orientation.lock) {
          await screen.orientation.lock("landscape");
        } else {
          showToast("请开启系统自动旋转并将手机横屏握持", true);
        }
      } catch {
        showToast("当前浏览器不支持自动旋转，请手动将设备横屏握持", true);
      }
    });
  }

  const mcToggleBtn = document.getElementById("mc-toggle-btn");
  if (mcToggleBtn) {
    mcToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const mc = document.getElementById("mission-card");
      if (!mc) return;
      const isCompact = mc.classList.toggle("compact");
      mcToggleBtn.textContent = isCompact ? "▸" : "▾";
    });
  }

  const tcbOk = document.getElementById("btn-tcb-ok");
  if (tcbOk) tcbOk.addEventListener("click", () => engine && engine.confirmTouchAction());
  const tcbCancel = document.getElementById("btn-tcb-cancel");
  if (tcbCancel) tcbCancel.addEventListener("click", () => engine && engine.clearTouchPending());
  const touchCancelTool = document.getElementById("btn-touch-cancel-tool");
  if (touchCancelTool) touchCancelTool.addEventListener("click", () => setTool("inspect"));

  window.addEventListener("orientationchange", () => {
    setTimeout(() => {
      syncMobileLandscapeDefaults();
      if (engine && engine._resize) engine._resize();
    }, 180);
  });

  // 键盘快捷键 1~9 切换建造工具，H 纯净观赏模式，Space 播放/暂停，Esc 关闭弹窗/退回检视
  window.addEventListener("keydown", (e) => {
    if (document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "SELECT")) return;
    if (e.code === "KeyH" && !document.body.classList.contains("on-title")) {
      setPureView(!cityApp.pureView);
      return;
    }
    const map = ["inspect", "pv", "wind", "hydro", "gt", "bess", "substation", "line", "demolish"];
    if (e.key >= "1" && e.key <= "9") {
      setTool(map[parseInt(e.key, 10) - 1]);
    } else if (e.key === "Escape") {
      if (cityApp.pureView) { setPureView(false); return; }
      closeAllPopovers();
      document.getElementById("saves-modal").classList.add("hidden");
      document.getElementById("manual-modal").classList.add("hidden");
      document.getElementById("welcome-modal").classList.add("hidden");
      document.getElementById("new-game-modal").classList.add("hidden");
      setTool("inspect");
    } else if (e.code === "Space" && !document.body.classList.contains("on-title")) {
      e.preventDefault();
      document.getElementById("btn-play").click();
    }
  });
}

async function initCity() {
  if (window.GridSoundEngine) {
    window.gridSfx = new GridSoundEngine();
  }
  engine = new IsoCityEngine(document.getElementById("iso-canvas"), {
    onBuild: buildNode,
    onDemolishNode: demolishNode,
    onDemolishLine: demolishLine,
    onAddLine: addLine,
    onSelectNode: (node) => {
      cityApp.selectedNodeId = node.id;
      cityApp.selectedLineId = null;
      cityApp.selectedTileCoord = null;
      renderInspector();
      if (isCompactPhoneLandscape()) setRightPanelCollapsed(false);
    },
    onSelectLine: (line) => {
      cityApp.selectedLineId = line ? line.id : null;
      cityApp.selectedNodeId = null;
      cityApp.selectedTileCoord = null;
      renderInspector();
      if (isCompactPhoneLandscape()) setRightPanelCollapsed(false);
    },
    onSelectTile: (tile) => {
      cityApp.selectedNodeId = null;
      cityApp.selectedLineId = null;
      cityApp.selectedTileCoord = { x: tile.x, y: tile.y };
      renderInspector();
      if (isCompactPhoneLandscape()) setRightPanelCollapsed(true);
    },
    onClearSelection: () => {
      cityApp.selectedNodeId = null;
      cityApp.selectedLineId = null;
      cityApp.selectedTileCoord = null;
      renderInspector();
      if (isCompactPhoneLandscape()) setRightPanelCollapsed(true);
    },
    onTouchPreview: (info) => renderTouchConfirmBar(info),
    onOverlayAutoChange: (mode) => updateLayerButtons(mode),
    onCancelTool: () => setTool("inspect"),
  });

  tutorial = new GridTutorialController({
    onToast: (msg, ok) => showToast(msg, ok),
    onAdvisorToggle: () => {
      if (cityApp.state) tutorial.updateAdvisor(cityApp.state);
    },
    onLocateTarget: (target) => {
      setTool("inspect");
      if (target.type === "line") {
        engine.selectedLineId = target.id;
        engine.selectedNodeId = null;
        cityApp.selectedLineId = target.id;
        cityApp.selectedNodeId = null;
        cityApp.selectedTileCoord = null;
        engine.focusLine(target.id, 11.2, "#ef4444");
      } else if (target.type === "node") {
        engine.selectedNodeId = target.id;
        engine.selectedLineId = null;
        cityApp.selectedNodeId = target.id;
        cityApp.selectedLineId = null;
        cityApp.selectedTileCoord = null;
        const nd = cityApp.state && cityApp.state.nodes.find((n) => n.id === target.id);
        if (nd) engine.focusGridTile(nd.x, nd.y, 10.8, "#ef4444");
      }
      renderInspector();
    },
  });

  bindUI();
  syncMobileLandscapeDefaults();
  const st = await apiGet("/api/city/state");
  updateUI(st);
  await stepCity(1);
  // 已由全新游戏开始界面 (#title-screen) 接管首屏，不再弹出旧欢迎框
}

window.addEventListener("DOMContentLoaded", initCity);
