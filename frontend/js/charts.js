/**
 * 零依赖高清 Canvas SCADA 示波器与对比图表引擎
 * 支持高分屏 (Retina / DPR) 渲染，彻底摆脱外部 CDN 依赖，毫秒级丝滑刷新。
 */

function setupHiDPI(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(120, Math.floor(rect.width));
  const h = Math.max(80, Math.floor(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawGridFrame(ctx, w, h, pad, yTicks, yFormatter, xLabels) {
  ctx.clearRect(0, 0, w, h);
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  // 网格横线与左 Y 轴标签
  ctx.font = "10px Consolas, monospace";
  ctx.textBaseline = "middle";
  yTicks.forEach(({ y, label, color, dashed }) => {
    ctx.beginPath();
    ctx.strokeStyle = color || "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = color ? 1.2 : 1;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.moveTo(pad.left, y);
    ctx.lineTo(w - pad.right, y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = color || "#94a3b8";
    ctx.textAlign = "right";
    ctx.fillText(label || yFormatter(y), pad.left - 6, y);
  });

  // X 轴时间刻度
  ctx.fillStyle = "#64748b";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  xLabels.forEach(({ x, text }) => {
    ctx.beginPath();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.09)";
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, h - pad.bottom);
    ctx.stroke();
    ctx.fillText(text, x, h - pad.bottom + 5);
  });

  return { plotW, plotH };
}

/**
 * 通道 1：系统频率实时示波器 (Hz)
 */
function renderFrequencyChart(canvas, history, totalSteps = 288) {
  const { ctx, w, h } = setupHiDPI(canvas);
  const pad = { top: 12, right: 16, bottom: 24, left: 46 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const yMin = 49.0;
  const yMax = 51.0;
  const mapY = (val) => pad.top + ((yMax - val) / (yMax - yMin)) * plotH;
  const mapX = (step) => pad.left + (step / Math.max(1, totalSteps - 1)) * plotW;

  const yTicks = [
    { y: mapY(51.0), label: "51.0" },
    { y: mapY(50.5), label: "50.5", color: "rgba(239,68,68,0.65)", dashed: true },
    { y: mapY(50.0), label: "50.0", color: "rgba(52,211,153,0.45)" },
    { y: mapY(49.5), label: "49.5", color: "rgba(239,68,68,0.65)", dashed: true },
    { y: mapY(49.0), label: "49.0" },
  ];

  const xLabels = [0, 4, 8, 12, 16, 20, 24].map((hr) => ({
    x: pad.left + (hr / 24) * plotW,
    text: `${String(hr).padStart(2, "0")}:00`,
  }));

  drawGridFrame(ctx, w, h, pad, yTicks, (v) => v, xLabels);

  // 绿色优良安全带 (49.8 ~ 50.2 Hz)
  ctx.fillStyle = "rgba(52, 211, 153, 0.08)";
  ctx.fillRect(pad.left, mapY(50.2), plotW, mapY(49.8) - mapY(50.2));

  if (!history || history.length === 0) {
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "center";
    ctx.font = "12px sans-serif";
    ctx.fillText("等待仿真数据流...", pad.left + plotW / 2, pad.top + plotH / 2);
    return;
  }

  // 瞬态极值 Nadir 曲线（琥珀色半透明）
  ctx.beginPath();
  ctx.strokeStyle = "rgba(245, 158, 11, 0.62)";
  ctx.lineWidth = 1.4;
  history.forEach((pt, idx) => {
    const x = mapX(pt.step);
    const y = mapY(Math.max(yMin, Math.min(yMax, pt.freq_nadir_hz)));
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // 稳态频率主曲线（霓虹青）
  ctx.beginPath();
  ctx.strokeStyle = "#22d3ee";
  ctx.lineWidth = 2.2;
  history.forEach((pt, idx) => {
    const x = mapX(pt.step);
    const y = mapY(Math.max(yMin, Math.min(yMax, pt.frequency_hz)));
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // 标红越限事故点
  history.forEach((pt) => {
    if (pt.status === "CRITICAL") {
      const x = mapX(pt.step);
      const y = mapY(Math.max(yMin, Math.min(yMax, pt.freq_nadir_hz)));
      ctx.beginPath();
      ctx.fillStyle = "#ef4444";
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // 最新值光点
  const last = history[history.length - 1];
  const lx = mapX(last.step);
  const ly = mapY(Math.max(yMin, Math.min(yMax, last.frequency_hz)));
  ctx.beginPath();
  ctx.fillStyle = last.status === "CRITICAL" ? "#ef4444" : "#22d3ee";
  ctx.arc(lx, ly, 4, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * 通道 2：源荷功率曲线 (kW) + 右轴储能 SOC (%) + 失负荷红柱
 */
function renderPowerChart(canvas, history, totalSteps = 288) {
  const { ctx, w, h } = setupHiDPI(canvas);
  const pad = { top: 12, right: 42, bottom: 24, left: 46 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const pMax = 1300;
  const mapY = (kw) => pad.top + ((pMax - kw) / pMax) * plotH;
  const mapSocY = (socPct) => pad.top + ((100 - socPct) / 100) * plotH;
  const mapX = (step) => pad.left + (step / Math.max(1, totalSteps - 1)) * plotW;

  const yTicks = [0, 300, 600, 900, 1200].map((kw) => ({
    y: mapY(kw),
    label: `${kw}`,
  }));

  const xLabels = [0, 4, 8, 12, 16, 20, 24].map((hr) => ({
    x: pad.left + (hr / 24) * plotW,
    text: `${String(hr).padStart(2, "0")}:00`,
  }));

  drawGridFrame(ctx, w, h, pad, yTicks, (v) => v, xLabels);

  // 右侧 Y 轴 SOC% 刻度
  ctx.font = "10px Consolas, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#34d399";
  [0, 50, 100].forEach((s) => {
    ctx.fillText(`${s}%`, w - pad.right + 5, mapSocY(s));
  });

  if (!history || history.length === 0) return;

  // 1. 失负荷红柱（最刺眼的警报）
  const barW = Math.max(2, plotW / totalSteps + 0.8);
  history.forEach((pt) => {
    if (pt.shed_kw > 2) {
      const x = mapX(pt.step);
      const y = mapY(Math.min(pMax, pt.shed_kw));
      ctx.fillStyle = "rgba(239, 68, 68, 0.78)";
      ctx.fillRect(x - barW / 2, y, barW, mapY(0) - y);
    }
  });

  const drawLine = (getter, color, width = 1.8, dashed = false, mapper = mapY) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [5, 4] : []);
    history.forEach((pt, idx) => {
      const x = mapX(pt.step);
      const y = mapper(getter(pt));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };

  drawLine((p) => p.pv_used_kw, "#facc15", 1.7);
  drawLine((p) => p.wind_used_kw, "#38bdf8", 1.5);
  drawLine((p) => p.gt_kw, "#fb923c", 1.8);
  drawLine((p) => p.base_load_kw, "#f8fafc", 1.8, true);
  drawLine((p) => p.bess_soc * 100, "#34d399", 2.0, false, mapSocY);
}

/**
 * PK 弹窗图表 A：24h PID vs MPC 频率轨迹叠加对比
 */
function renderPKFreqChart(canvas, pidSeries, mpcSeries) {
  const { ctx, w, h } = setupHiDPI(canvas);
  const pad = { top: 12, right: 16, bottom: 24, left: 46 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const yMin = 49.0;
  const yMax = 51.0;
  const mapY = (val) => pad.top + ((yMax - val) / (yMax - yMin)) * plotH;
  const mapX = (hr) => pad.left + (hr / 24) * plotW;

  const yTicks = [
    { y: mapY(51.0), label: "51.0" },
    { y: mapY(50.5), label: "50.5", color: "rgba(239,68,68,0.65)", dashed: true },
    { y: mapY(50.0), label: "50.0", color: "rgba(52,211,153,0.45)" },
    { y: mapY(49.5), label: "49.5", color: "rgba(239,68,68,0.65)", dashed: true },
    { y: mapY(49.0), label: "49.0" },
  ];
  const xLabels = [0, 4, 8, 12, 16, 20, 24].map((hr) => ({
    x: mapX(hr),
    text: `${String(hr).padStart(2, "0")}:00`,
  }));

  drawGridFrame(ctx, w, h, pad, yTicks, (v) => v, xLabels);
  ctx.fillStyle = "rgba(52, 211, 153, 0.08)";
  ctx.fillRect(pad.left, mapY(50.2), plotW, mapY(49.8) - mapY(50.2));

  const plotSeries = (series, color, width, dashed) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [5, 3] : []);
    series.forEach((pt, idx) => {
      const x = mapX(pt.hour);
      const y = mapY(Math.max(yMin, Math.min(yMax, pt.freq_nadir_hz)));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };

  plotSeries(pidSeries, "#f97316", 1.9, true);
  plotSeries(mpcSeries, "#22d3ee", 2.3, false);
}

/**
 * PK 弹窗图表 B：24h PID vs MPC 储能 SOC 策略 & 停电切负荷对比
 */
function renderPKSocChart(canvas, pidSeries, mpcSeries) {
  const { ctx, w, h } = setupHiDPI(canvas);
  const pad = { top: 12, right: 16, bottom: 24, left: 46 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const mapY = (pct) => pad.top + ((100 - pct) / 100) * plotH;
  const mapX = (hr) => pad.left + (hr / 24) * plotW;

  const yTicks = [0, 25, 50, 75, 100].map((v) => ({
    y: mapY(v),
    label: `${v}%`,
    color: v === 10 ? "rgba(239,68,68,0.5)" : undefined,
  }));
  const xLabels = [0, 4, 8, 12, 16, 20, 24].map((hr) => ({
    x: mapX(hr),
    text: `${String(hr).padStart(2, "0")}:00`,
  }));

  drawGridFrame(ctx, w, h, pad, yTicks, (v) => v, xLabels);

  // 绘制失负荷柱状区（映射到 0~100% 底部高度直观展示停电时段）
  pidSeries.forEach((pt) => {
    if (pt.shed_kw > 3) {
      const x = mapX(pt.hour);
      const bh = Math.min(plotH * 0.7, (pt.shed_kw / 450) * plotH);
      ctx.fillStyle = "rgba(239, 68, 68, 0.55)";
      ctx.fillRect(x - 2, mapY(0) - bh, 4, bh);
    }
  });
  mpcSeries.forEach((pt) => {
    if (pt.shed_kw > 3) {
      const x = mapX(pt.hour);
      const bh = Math.min(plotH * 0.7, (pt.shed_kw / 450) * plotH);
      ctx.fillStyle = "rgba(168, 85, 247, 0.7)";
      ctx.fillRect(x - 1.5, mapY(0) - bh, 3, bh);
    }
  });

  const plotSoc = (series, color, width, dashed) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [5, 3] : []);
    series.forEach((pt, idx) => {
      const x = mapX(pt.hour);
      const y = mapY(pt.bess_soc);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };

  plotSoc(pidSeries, "#f97316", 1.9, true);
  plotSoc(mpcSeries, "#34d399", 2.4, false);
}

window.ScadaCharts = {
  renderFrequencyChart,
  renderPowerChart,
  renderPKFreqChart,
  renderPKSocChart,
};
