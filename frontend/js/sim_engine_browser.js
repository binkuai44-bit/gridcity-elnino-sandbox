/**
 * 纯浏览器离线版核心引擎（双模式架构：🎮 游戏经营模式 + 🔬 专业自由模式）
 *
 * 游戏模式特性：
 * - 7 天成长经营挑战（Day 1 温和起步 -> Day 7 超强厄尔尼诺大风暴，通关可转无尽模式）；
 * - 开局自选：用电侧规模（小镇/中型市域/大型都市群，由系统按地形随机分配，局中不可建删负荷）、
 *   经营难度（轻松/标准/地狱）、电气硬核度（休闲保电/进阶调度/全硬核）；
 * - 真实经济账本：启动资金、建造/拉线/升级实扣、拆除 70% 折旧退钱、分时售电收入、燃机燃料与运维、停电违约金；
 * - 符合现实工程幅度的电厂原地技改升级（Lv.1 -> Lv.2，+20%~25% 增容/降耗/提效）；
 * - 完整保留 3D DEM 地形、直流潮流 B*theta=P、无功电压潮流 B_q*dV=Q、四季、涨枯水期水库调节与抽水蓄能！
 */

(function () {
  const TILE_AREA_KM2 = 0.04;
  // 游戏时间尺度经济缩放：将 1 个游戏日的售电/燃料/停电现金流合理映射到万元级，适配 7 天扩建经营节奏
  const GAME_CASH_SCALE = 100.0;

  const TERRAIN_PRESETS = {
    canyon_hydro: { id: "canyon_hydro", name: "🏔 高山峡谷（川西水风光）", desc: "西北高山脊、大落差峡谷河道、东南平缓城市盆地。" },
    ridge_wind: { id: "ridge_wind", name: "🌬 风脊走廊（山地风电带）", desc: "北部与西部强迎风山脊，中部向阳缓坡，南部宽谷城区。" },
    plateau_solar: { id: "plateau_solar", name: "☀️ 高原台地（西北风光基地）", desc: "高海拔开阔向阳阶地，光照辐射极强，水电资源稀缺。" },
  };

  const MAP_SIZES = {
    small: { id: "small", name: "📐 5.6 km² (14×10 紧凑)", cols: 14, rows: 10, area_km2: 5.6 },
    medium: { id: "medium", name: "📐 9.4 km² (18×13 标准)", cols: 18, rows: 13, area_km2: 9.4 },
    large: { id: "large", name: "📐 14.1 km² (22×16 广袤)", cols: 22, rows: 16, area_km2: 14.1 },
  };

  const CITY_SCALES = {
    town: { id: "town", name: "🏘 小镇电网", load_count: 3, map_size_id: "small", base_cash_wan: 340, desc: "3 座城市负荷区，起步压力温和，适合快速上手" },
    city: { id: "city", name: "🏙 中型市域", load_count: 4, map_size_id: "medium", base_cash_wan: 450, desc: "4 座核心负荷区（含医院/CBD），经典平衡体验" },
    metro: { id: "metro", name: "🌆 大型都市群", load_count: 6, map_size_id: "large", base_cash_wan: 660, desc: "6 座高密负荷区分布在广袤盆地，考验多通道环网规划" },
  };

  // 按真实电力系统发展史设计的 4 阶科技解锁体系（仅游戏模式生效；专业模式默认全解锁）
  const TECH_TIERS = [
    {
      tier: 0,
      name: "传统水火配网期",
      unlocks_buildings: ["gt", "hydro", "substation", "capacitor", "reactor"],
      unlocks_features: ["double_circuit"],
      summary: "常规燃机、水电、变电站与 10kV 双回配网",
    },
    {
      tier: 1,
      name: "新能源并网与降损期",
      unlocks_buildings: ["pv", "wind"],
      unlocks_features: ["bundle"],
      summary: "解锁 ☀️ 光伏电站、🌀 风力发电、🔀 双分裂导线改造",
    },
    {
      tier: 2,
      name: "高压主干与电化学储能期",
      unlocks_buildings: ["bess"],
      unlocks_features: ["stepup35"],
      summary: "解锁 🔋 电化学储能电站、⚡ 35kV 超低损升压主干线",
    },
    {
      tier: 3,
      name: "大型抽蓄调节与存量技改期",
      unlocks_buildings: ["pumped_hydro"],
      unlocks_features: ["lv2_upgrade"],
      summary: "解锁 ♻️ 高落差抽水蓄能、★ 全场站 Lv.2 存量增效技改",
    },
  ];

  // 游戏模式 6 阶引导式成长任务链（解决开局不知道干嘛、持续给足正向爽感）
  const MISSION_CHAIN = [
    {
      id: "m1_lightup",
      title: "🚨 紧急送电：点亮黑灯城区",
      desc: "按 [8] 选「⚡拉电线」，将黑灯的医院和 CBD 连到变电站或邻近电源，点亮全城！",
      reward_wan: 65,
      unlock_tier: 1,
      unlock_text: "☀️ 光伏 + 🌀 风电 + 🔀 双分裂导线",
      action_hint: "定位黑灯城区",
    },
    {
      id: "m2_green",
      title: "🌿 迈入绿电时代",
      desc: "点左侧 💨风能 或 ☀️阳坡 图层，在黄金地形新建 1 座风电或光伏并连线入网（触发选址暴击另有奖金！）",
      reward_wan: 50,
      unlock_tier: 2,
      unlock_text: "🔋 储能电站 + ⚡ 35kV 升压主干线",
      action_hint: "切换风/光图层",
    },
    {
      id: "m3_loss",
      title: "⚡ 电网降损增容改造",
      desc: "点左侧 🔥线损 图层选中高损耗主干线，完成 1 次「⚡35kV升压」或「🔀双分裂导线」改造！",
      reward_wan: 55,
      unlock_tier: 3,
      unlock_text: "♻️ 抽水蓄能 + ★ Lv.2 存量技改",
      action_hint: "查看线损热力",
    },
    {
      id: "m4_storage",
      title: "🔋 建设电网缓冲器",
      desc: "新建 1 座 🔋储能电站 或高落差河道 ♻️抽水蓄能 并连线入网，平抑乌云波动与峰谷套利！",
      reward_wan: 60,
      unlock_tier: null,
      unlock_text: "",
      action_hint: "准备储能选址",
    },
    {
      id: "m5_upgrade",
      title: "★ 存量电厂技改增容",
      desc: "选中地图上任意已建发电厂或变电站，完成 1 次 Lv.2 存量工程技改升级！",
      reward_wan: 65,
      unlock_tier: null,
      unlock_text: "",
      action_hint: "选中主力电厂",
    },
    {
      id: "m6_survive",
      title: "🏆 扛过 7 天厄尔尼诺大考",
      desc: "合理扩建环网与储能，保持盈利与供电安全，挺过 Day 7 超强厄尔尼诺极端风暴！",
      reward_wan: 120,
      unlock_tier: null,
      unlock_text: "",
      action_hint: "",
    },
  ];

  const DIFFICULTIES = {
    easy: { id: "easy", name: "🌱 轻松经营", cash_mult: 1.30, load_growth_mult: 0.88, penalty_mult: 0.60, cloud_freq: 0.6, desc: "资金宽裕、负荷温和、停电违约金较低" },
    normal: { id: "normal", name: "⚡ 标准挑战", cash_mult: 1.00, load_growth_mult: 1.00, penalty_mult: 1.00, cloud_freq: 1.0, desc: "均衡收支与逐日升级的厄尔尼诺天气挑战" },
    hard: { id: "hard", name: "🔥 厄尔尼诺地狱", cash_mult: 0.80, load_growth_mult: 1.12, penalty_mult: 1.45, cloud_freq: 1.4, desc: "资金紧张、高温猛烈、高频积雨云与严苛违约金" },
  };

  const REALISM_TIERS = {
    casual: { id: "casual", name: "🎮 休闲保电", auto_avc: true, strict_volt_fine: false, trip_ticks: 8, desc: "自动稳压系统兜底，专心赚钱、选址建电站与拉环网防过载" },
    standard: { id: "standard", name: "⚡ 进阶调度", auto_avc: false, strict_volt_fine: false, trip_ticks: 5, desc: "开放手动投切电容/电抗与水期分工，兼具玩法与电力深度" },
    hardcore: { id: "hardcore", name: "🔬 全硬核专家", auto_avc: false, strict_volt_fine: true, trip_ticks: 4, desc: "全手动调频调压（电容/电抗/OLTC/励磁），电压越限也扣违约金" },
  };

  // 7 天厄尔尼诺逐步升级剧本表
  const DAY_PROFILES = [
    { day: 1, title: "Day 1 · 温和起步", oni: 0.7, load_mult: 0.86, hydro_hint: "wet", brief: "气候温和，利用分时峰谷电价赚取第一桶金，顺手加固跨河主干线。" },
    { day: 2, title: "Day 2 · 午后初热", oni: 1.2, load_mult: 0.94, hydro_hint: "wet", brief: "气温开始抬升，午间会出现局部强对流云团遮挡光伏。" },
    { day: 3, title: "Day 3 · 城市扩载", oni: 1.6, load_mult: 1.02, hydro_hint: "normal", brief: "城区用电稳步增长，建议布局储能电站并把核心干线升为双回线。" },
    { day: 4, title: "Day 4 · 热浪预警", oni: 2.0, load_mult: 1.08, hydro_hint: "normal", brief: "副热带高压增强，午后突破 38℃，注意末端欠压与空调尖峰！" },
    { day: 5, title: "Day 5 · 伏旱偏枯", oni: 2.3, load_mult: 1.14, hydro_hint: "dry", brief: "厄尔尼诺引发夏旱来水锐减，水电转入调峰调频、燃机扛稳基荷！" },
    { day: 6, title: "Day 6 · 酷暑静稳", oni: 2.6, load_mult: 1.20, hydro_hint: "dry", brief: "傍晚风速跌至静稳，全靠储能/抽蓄与技改增容机组顶过晚高峰。" },
    { day: 7, title: "Day 7 · 终极厄尔尼诺风暴", oni: 3.0, load_mult: 1.26, hydro_hint: "dry", brief: "42℃ 极端热浪 + 连续强对流积雨云 + 静稳夜！挺过今天即赢下 7 天大考！" },
  ];

  const SEASONS = {
    spring: { id: "spring", name: "🌸 春季", default_hydro_regime: "normal", base_temp_c: 18.0, temp_swing_c: 5.0, solar_mult: 0.96, day_start: 6.0, day_end: 18.8, wind_mult: 1.24, load_mult: 0.82, load_pf: 0.92, desc: "春风充沛、负荷较轻" },
    summer: { id: "summer", name: "☀️ 夏季", default_hydro_regime: "wet", base_temp_c: 27.0, temp_swing_c: 5.8, solar_mult: 1.12, day_start: 5.4, day_end: 19.6, wind_mult: 0.95, load_mult: 1.08, load_pf: 0.84, desc: "高温叠加厄尔尼诺空调负荷暴涨" },
    autumn: { id: "autumn", name: "🍂 秋季", default_hydro_regime: "normal", base_temp_c: 19.5, temp_swing_c: 5.2, solar_mult: 0.92, day_start: 6.2, day_end: 18.2, wind_mult: 1.05, load_mult: 0.86, load_pf: 0.91, desc: "秋高气爽，风光电平衡" },
    winter: { id: "winter", name: "❄️ 冬季", default_hydro_regime: "dry", base_temp_c: 2.0, temp_swing_c: 4.8, solar_mult: 0.64, day_start: 7.3, day_end: 17.2, wind_mult: 1.18, load_mult: 1.02, load_pf: 0.93, desc: "枯水期水电锐减，电采暖双峰" },
  };

  const HYDRO_REGIMES = {
    auto: { id: "auto", name: "🌊 水期:自动", inflow_ratio: null, desc: "随季节/天数自动演进" },
    wet: { id: "wet", name: "🌊 涨水期 (丰水)", inflow_ratio: 1.12, desc: "来水极丰！水电扛基荷满发防弃水" },
    normal: { id: "normal", name: "⚖ 平水期", inflow_ratio: 0.68, desc: "来水适中，水火均衡配合" },
    dry: { id: "dry", name: "🏜 枯水期 (枯水)", inflow_ratio: 0.28, desc: "来水稀缺！燃机扛基荷，水电调峰调频" },
  };

  const OP_MODES = {
    normal: { id: "normal", name: "🔄 日常运行", desc: "24 小时自然负荷曲线" },
    max_mode: { id: "max_mode", name: "🔺 最大运行方式", desc: "极限重载 ×1.32，易过载欠压" },
    min_mode: { id: "min_mode", name: "🔻 最小运行方式", desc: "极限轻载 ×0.34，易费兰蒂过压" },
  };

  // 含符合现实工程幅度的 Lv.2 技改升级定义！
  const BUILDING_CATALOG = {
    pv: {
      type: "pv", name: "光伏电站", category: "gen", rated_kw: 220, q_max_kvar: 60, capex_wan: 110, max_slope: 22, om_wan_day: 2.5,
      upgrade: { name: "二期双面阵列扩建", cost_ratio: 0.50, power_mult: 1.25, expand_on_upgrade: true, detail: "占地 1×2 (+1格) · 装机 +25% (275kW) · 高温衰减减半" },
      desc: "零燃料费！向阳南坡加成显著，Lv.2 扩建需相邻 1 格平地",
    },
    wind: {
      type: "wind", name: "风力发电", category: "gen", rated_kw: 200, q_max_kvar: 60, capex_wan: 140, max_slope: 36, om_wan_day: 3.5,
      upgrade: { name: "高塔大叶轮立式换装", cost_ratio: 0.55, power_mult: 1.25, expand_on_upgrade: false, detail: "原地立体增高 · 装机 +25% (250kW) · 切入风速降至 2.5m/s" },
      desc: "零燃料费！山脊迎风面加速 (P∝v³)，可建于陡坡山地",
    },
    hydro: {
      type: "hydro", name: "调节水电站", category: "gen", rated_kw: 220, reservoir_kwh: 920, q_max_kvar: 160, capex_wan: 180, max_slope: 45, om_wan_day: 4.0,
      upgrade: { name: "二期副坝双机组扩建", cost_ratio: 0.55, power_mult: 1.20, cap_mult: 1.25, expand_on_upgrade: true, detail: "沿河道扩占 +1 格 · 装机 +20% · 调节库容 +25%" },
      desc: "零燃料费！自带调节水库，Lv.2 扩建需相邻 1 格河道",
    },
    pumped_hydro: {
      type: "pumped_hydro", name: "抽水蓄能", category: "storage", rated_kw: 240, capacity_kwh: 1100, q_max_kvar: 180, min_head_m: 22, capex_wan: 230, max_slope: 45, om_wan_day: 4.5,
      upgrade: { name: "二期双压力管道扩建", cost_ratio: 0.55, power_mult: 1.20, cap_mult: 1.20, expand_on_upgrade: true, detail: "占地 1×2 (+1格) · 功率/库容 +20% · 效率提至 82%" },
      desc: "高落差河道 (ΔH≥22m) 专属：谷电抽水、尖峰放水套利+稳频",
    },
    gt: {
      type: "gt", name: "燃气电厂", category: "gen", rated_kw: 320, q_max_kvar: 220, capex_wan: 240, max_slope: 16, om_wan_day: 6.0,
      upgrade: { name: "二期联合循环冷却塔扩建", cost_ratio: 0.52, power_mult: 1.20, fuel_mult: 0.85, expand_on_upgrade: true, detail: "占地 1×2 (+1格) · 装机 +20% (384kW) · 气耗降 15%" },
      desc: "稳定可控主力与同步惯量支撑，Lv.2 扩建需相邻 1 格平地",
    },
    bess: {
      type: "bess", name: "储能电站", category: "storage", rated_kw: 220, capacity_kwh: 660, q_max_kvar: 140, capex_wan: 160, max_slope: 18, om_wan_day: 3.0,
      upgrade: { name: "二期液冷集装箱方阵扩建", cost_ratio: 0.50, power_mult: 1.25, cap_mult: 1.35, expand_on_upgrade: true, detail: "占地 1×2 (+1格) · 功率 +25% · 电量 +35% (890kWh)" },
      desc: "毫秒级平抑乌云骤降，峰谷套利，Lv.2 扩建需相邻 1 格平地",
    },
    capacitor: {
      type: "capacitor", name: "并联电容器", category: "reactive", rated_kw: 0, step_kvar: 85, capex_wan: 38, max_slope: 24, om_wan_day: 0.8,
      upgrade: { name: "双层电容塔架立式扩容", cost_ratio: 0.55, q_mult: 1.35, expand_on_upgrade: false, detail: "原地双层叠架 · 每档容性无功 +35% (+115 kvar/档)" },
      desc: "发出容性无功 (+Q)，治理重载末端低电压 (<0.95 pu)",
    },
    reactor: {
      type: "reactor", name: "并联电抗器", category: "reactive", rated_kw: 0, step_kvar: -85, capex_wan: 42, max_slope: 24, om_wan_day: 0.8,
      upgrade: { name: "高压声学隔栅大线圈改造", cost_ratio: 0.55, q_mult: 1.35, expand_on_upgrade: false, detail: "原地立体增高 · 每档感性吸收 +35% (-115 kvar/档)" },
      desc: "吸收多余容性无功 (-Q)，治理轻载过电压 (>1.05 pu)",
    },
    substation: {
      type: "substation", name: "变电站枢纽", category: "grid", rated_kw: 0, capex_wan: 45, max_slope: 28, om_wan_day: 1.0,
      upgrade: { name: "二期双主变 + 宽域OLTC扩建", cost_ratio: 0.60, expand_on_upgrade: true, detail: "占地 1×2 (+1格) · 增配二期主变 · OLTC 拓宽至 0.92~1.08 pu" },
      desc: "输电汇流与环网中继枢纽，Lv.2 扩建需相邻 1 格平地",
    },
    residential: { type: "residential", name: "居民区", category: "load", base_kw: 155, capex_wan: 0, max_slope: 20, priority: 1, desc: "高温空调负荷大，不可由玩家建删" },
    commercial: { type: "commercial", name: "商业中心", category: "load", base_kw: 215, capex_wan: 0, max_slope: 20, priority: 2, desc: "高价值工商业用电中心，不可建删" },
    hospital: { type: "hospital", name: "中心医院", category: "load", base_kw: 145, capex_wan: 0, max_slope: 20, priority: 3, desc: "一级生命线保电负荷，断电违约金 2.5 倍！" },
    factory: { type: "factory", name: "工业区工厂", category: "load", base_kw: 195, capex_wan: 0, max_slope: 18, priority: 2, desc: "高密度重工业用电负荷，不可由玩家建删" },
  };

  function clip(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function roundN(v, d = 1) { const f = Math.pow(10, d); return Math.round(v * f) / f; }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function touTariffYuan(hr) {
    if (hr < 7 || hr >= 23) return 0.42;     // 谷电
    if (hr >= 18 && hr < 22) return 1.52;    // 晚间尖峰高价！
    if (hr >= 11 && hr < 15) return 1.18;    // 午间高峰
    return 0.78;                             // 平段
  }

  function solveLinear(A, b) {
    const n = b.length;
    if (n === 0) return [];
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let pivot = col, maxAbs = Math.abs(M[col][col]);
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > maxAbs) { maxAbs = Math.abs(M[r][col]); pivot = r; }
      }
      if (maxAbs < 1e-9) M[col][col] = 1e-6;
      else if (pivot !== col) { const tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp; }
      const diag = M[col][col];
      for (let r = col + 1; r < n; r++) {
        const f = M[r][col] / diag;
        if (Math.abs(f) < 1e-12) continue;
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = M[r][n];
      for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
      x[r] = Math.abs(M[r][r]) > 1e-9 ? s / M[r][r] : 0;
    }
    return x;
  }

  function generateDemTerrain(cols, rows, preset, seed) {
    if (!TERRAIN_PRESETS[preset]) preset = "canyon_hydro";
    const randNoise = mulberry32(seed);
    const octaves = [];
    let amp = 0.55, freq = 1.0, totalAmp = 0;
    for (let o = 0; o < 4; o++) {
      octaves.push({ amp, freq, px: randNoise() * Math.PI * 2, py: randNoise() * Math.PI * 2, ang: randNoise() * Math.PI });
      totalAmp += amp; amp *= 0.48; freq *= 1.95;
    }

    const elev = Array.from({ length: rows + 1 }, () => new Array(cols + 1).fill(0));
    for (let y = 0; y <= rows; y++) {
      const gy = y / rows;
      for (let x = 0; x <= cols; x++) {
        const gx = x / cols;
        let acc = 0;
        for (const oc of octaves) {
          const ux = gx * Math.cos(oc.ang) - gy * Math.sin(oc.ang);
          const uy = gx * Math.sin(oc.ang) + gy * Math.cos(oc.ang);
          acc += oc.amp * (0.5 + 0.25 * Math.sin(ux * oc.freq * 4.2 + oc.px) + 0.25 * Math.cos(uy * oc.freq * 4.2 + oc.py));
        }
        const nVal = acc / totalAmp;
        let h = 30;
        if (preset === "canyon_hydro") {
          const macro = 360 * Math.exp(-((gx - 0.12) ** 2 / 0.28 + (gy - 0.14) ** 2 / 0.34));
          const rn = 160 * Math.exp(-((gy - 0.08) ** 2 / 0.05 + (gx - 0.52) ** 2 / 0.18));
          const rw = 170 * Math.exp(-((gx - 0.08) ** 2 / 0.05 + (gy - 0.65) ** 2 / 0.22));
          h = 25 + macro + rn + rw + 95 * nVal;
          const basin = Math.exp(-((gx - 0.80) ** 2 / 0.12 + (gy - 0.58) ** 2 / 0.18));
          h = h * (1 - 0.68 * basin) + 28 * basin;
        } else if (preset === "ridge_wind") {
          const nr = 290 * Math.exp(-((gy - 0.14) ** 2 / 0.045)) * (0.75 + 0.35 * Math.sin(gx * 5.0));
          const wp = 210 * Math.exp(-((gx - 0.14) ** 2 / 0.06 + (gy - 0.58) ** 2 / 0.18));
          h = 32 + nr + wp + 80 * nVal;
          const basin = Math.exp(-((gx - 0.78) ** 2 / 0.13 + (gy - 0.64) ** 2 / 0.16));
          h = h * (1 - 0.65 * basin) + 30 * basin;
        } else {
          const pl = 195 + 110 * (1 - gy) * 0.75 + 70 * (1 - gx) * 0.5;
          const np = 140 * Math.exp(-((gx - 0.18) ** 2 / 0.07 + (gy - 0.15) ** 2 / 0.08));
          h = pl + np + 55 * nVal;
          const basin = Math.exp(-((gx - 0.78) ** 2 / 0.12 + (gy - 0.60) ** 2 / 0.16));
          h = h * (1 - 0.38 * basin) + 125 * basin;
        }
        elev[y][x] = h;
      }
    }

    const randRiv = mulberry32(seed + 101);
    let cx = Math.floor(cols * (preset !== "plateau_solar" ? 0.36 : 0.44));
    const riverPath = [];
    const choices = [-1, 0, 0, 1];
    for (let cy = 0; cy < rows; cy++) {
      riverPath.push([cx, cy]);
      if (cy < rows - 1) {
        const sc = choices[Math.floor(randRiv() * choices.length)];
        const nx = Math.max(2, Math.min(cols - 7, cx + sc));
        if (nx !== cx) riverPath.push([nx, cy]);
        cx = nx;
      }
    }
    const riverSet = new Set(riverPath.map(([x, y]) => `${x}_${y}`));
    const nRiv = riverPath.length;
    for (let i = 0; i < nRiv; i++) {
      const [rx, ry] = riverPath[i];
      const frac = 1 - i / Math.max(1, nRiv - 1);
      const targetH = preset === "canyon_hydro" ? Math.pow(frac, 1.45) * 240 + 18 : preset === "ridge_wind" ? Math.pow(frac, 1.25) * 145 + 20 : Math.pow(frac, 1.15) * 95 + 110;
      for (const dy of [0, 1]) for (const dx of [0, 1]) {
        elev[ry + dy][rx + dx] = Math.min(elev[ry + dy][rx + dx], targetH + 18) * 0.35 + targetH * 0.65;
      }
    }

    const smoothed = elev.map((r) => [...r]);
    for (let y = 1; y < rows; y++) {
      for (let x = 1; x < cols; x++) {
        smoothed[y][x] = elev[y][x] * 0.72 + (elev[y - 1][x] + elev[y + 1][x] + elev[y][x - 1] + elev[y][x + 1]) * 0.07;
      }
    }

    const candidates = [];
    const xStart = Math.max(Math.floor(cols * 0.58), cols - 7);
    for (let y = 1; y < rows - 1; y++) {
      for (let x = xStart; x < cols - 1; x++) {
        if (riverSet.has(`${x}_${y}`)) continue;
        const c4 = [smoothed[y][x], smoothed[y][x + 1], smoothed[y + 1][x + 1], smoothed[y + 1][x]];
        const avg = (c4[0] + c4[1] + c4[2] + c4[3]) / 4;
        const span = Math.max(...c4) - Math.min(...c4);
        candidates.push([avg + span * 2.5, x, y]);
      }
    }
    candidates.sort((a, b) => a[0] - b[0]);
    const urbanSet = new Set();
    const urbanList = [];
    for (const [, ux, uy] of candidates) {
      if (urbanList.length < 22) { urbanSet.add(`${ux}_${uy}`); urbanList.push([ux, uy]); }
    }

    const centerElev = Array.from({ length: rows }, (_, y) =>
      Array.from({ length: cols }, (_, x) => 0.25 * (smoothed[y][x] + smoothed[y][x + 1] + smoothed[y + 1][x + 1] + smoothed[y + 1][x]))
    );
    const riverHead = {};
    for (let i = 0; i < nRiv; i++) {
      const [rx, ry] = riverPath[i];
      const [ux, uy] = riverPath[Math.max(0, i - 1)];
      const [dx, dy] = riverPath[Math.min(nRiv - 1, i + 1)];
      riverHead[`${rx}_${ry}`] = roundN(clip(Math.max(6, (centerElev[uy][ux] - centerElev[dy][dx]) * (i > 0 && i < nRiv - 1 ? 1.2 : 1.8)), 6, 75), 1);
    }

    let minE = 1e9, maxE = -1e9;
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      if (centerElev[y][x] < minE) minE = centerElev[y][x];
      if (centerElev[y][x] > maxE) maxE = centerElev[y][x];
    }
    if (maxE <= minE + 1) maxE = minE + 1;

    const tiles = [];
    for (let y = 0; y < rows; y++) {
      const row = [];
      for (let x = 0; x < cols; x++) {
        const hNW = smoothed[y][x], hNE = smoothed[y][x + 1], hSE = smoothed[y + 1][x + 1], hSW = smoothed[y + 1][x];
        const avgH = (hNW + hNE + hSE + hSW) / 4;
        const dzdx = ((hNE + hSE) - (hNW + hSW)) / 2;
        const dzdy = ((hSW + hSE) - (hNW + hNE)) / 2;
        const slopeDeg = roundN((Math.atan(Math.hypot(dzdx, dzdy) / 200) * 180) / Math.PI, 1);
        const aspectSouth = clip(-dzdy / 35, -1, 1);
        let nbSum = 0, nbCnt = 0;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) {
            if (nx !== x || ny !== y) { nbSum += centerElev[ny][nx]; nbCnt++; }
          }
        }
        const ridgeFactor = roundN(clip((avgH - nbSum / Math.max(1, nbCnt)) / 28, -1, 1), 2);
        const relH = (avgH - minE) / (maxE - minE);
        const isRiver = riverSet.has(`${x}_${y}`);
        const headM = isRiver ? (riverHead[`${x}_${y}`] || 15) : 0;
        row.push({
          x, y,
          biome: isRiver ? "water" : urbanSet.has(`${x}_${y}`) ? "urban" : relH > 0.76 ? "peak" : relH > 0.5 ? "mountain" : relH > 0.25 ? "hill" : "plain",
          elevation_m: roundN(avgH, 1),
          slope_deg: slopeDeg,
          aspect_south: roundN(aspectSouth, 2),
          ridge_factor: ridgeFactor,
          is_river: isRiver,
          head_m: headM,
          wind_mult: roundN(clip(0.84 + 0.36 * relH + 0.24 * ridgeFactor, 0.65, 1.48), 2),
          solar_mult: roundN(clip(0.95 + 0.14 * aspectSouth + 0.14 * relH - Math.max(0, -ridgeFactor) * 0.16, 0.68, 1.24), 2),
          hydro_mult: isRiver ? roundN(clip(headM / 30, 0.35, 1.85), 2) : 0,
          cost_mult: roundN(1 + Math.max(0, slopeDeg - 4) * 0.025, 2),
          corners_m: [roundN(hNW, 1), roundN(hNE, 1), roundN(hSE, 1), roundN(hSW, 1)],
        });
      }
      tiles.push(row);
    }
    return { vertexElev: smoothed.map((r) => r.map((v) => roundN(v, 1))), tiles, riverPath, urbanList };
  }

  class BrowserCitySandbox {
    constructor() {
      // === 双模式顶层状态：game (经济经营) vs pro (专业自由研究) ===
      this.app_mode = "game";           // "game" | "pro"
      this.city_scale = "city";         // "town" | "city" | "metro"
      this.difficulty = "normal";       // "easy" | "normal" | "hard"
      this.realism = "standard";        // "casual" | "standard" | "hardcore"

      // 7 天经营与经济账本
      this.day = 1;
      this.target_days = 7;
      this.endless_mode = false;
      this.cash_wan = 420.0;
      this.cashflow_per_hr = 0.0;
      this.day_revenue_wan = 0.0;
      this.day_fuel_om_wan = 0.0;
      this.day_penalty_wan = 0.0;
      this.day_shed_kwh = 0.0;
      this.day_green_kwh = 0.0;
      this.day_total_kwh = 0.0;
      this.total_profit_wan = 0.0;
      this.pending_day_report = null;   // 每天 24:00 弹出的经营战报
      this.game_over = null;            // { reason: "bankrupt" | "victory", ... }
      this.unlock_tier = 0;             // 游戏模式当前解锁科技阶梯 (0~3)
      this.mission_idx = 0;             // 当前主线任务索引
      this.completed_missions = [];
      this.stats_line_upgrades = 0;
      this.stats_lv2_upgrades = 0;
      this.last_event_seq = 0;
      this.last_game_event = null;      // { seq, kind: "crit"|"mission_done", ... }

      this.map_size_id = "medium";
      this.cols = MAP_SIZES.medium.cols;
      this.rows = MAP_SIZES.medium.rows;
      this.terrain_preset = "canyon_hydro";
      this.terrain_seed = 42;

      this.vertex_elev = [];
      this.tiles = [];
      this.river_path = [];
      this.urban_candidates = [];
      this.nodes = {};
      this.lines = {};
      this.clouds = [];

      this.step_idx = 0;
      this.total_steps = 288;
      this.season = "summer";
      this.hydro_regime = "auto";
      this.effective_hydro_regime = "wet";
      this.op_mode = "normal";
      this.oni = 0.7;
      this.controller_mode = "mpc";

      this.frequency_hz = 50.0;
      this.h_eff_s = 3.6;
      this.v_min_pu = 1.0; this.v_max_pu = 1.0;
      this.heat_boost_steps = 0; this.wind_lull_steps = 0;
      this.temperature_c = 28.0; this.wind_speed_ms = 7.5;
      this.solar_clear_factor = 0.0; this.inflow_ratio_now = 1.0;
      this.tou_price_now = 0.42;

      this.total_cost_yuan = 0; this.total_shed_kwh = 0; this.total_spillage_kwh = 0;
      this.max_freq_dev_hz = 0; this.trip_count = 0;
      this.total_loss_kw = 0; this.loss_rate_pct = 0;
      this.pf_solver = "FDLF"; this.ac_converged = true; this.ac_iters = 0;
      this.ac_max_mismatch = 0; this.ac_worst_bus = ""; this.uvls_shed_kw = 0;
      this.freq_history = []; this.events_log = [];
      this._line_seq = 1; this._cloud_seq = 1;

      this.startNewGame({ city_scale: "city", difficulty: "normal", realism: "standard", terrain_preset: "canyon_hydro", seed: 42 });
    }

    _nodeId(x, y) { return `n_${x}_${y}`; }

    _log(level, msg) {
      const hr = (this.step_idx * 5) / 60;
      const hh = String(Math.floor(hr) % 24).padStart(2, "0");
      const mm = String(Math.round((hr - Math.floor(hr)) * 60) % 60).padStart(2, "0");
      this.events_log.unshift({ time: `D${this.day} ${hh}:${mm}`, level, msg });
      if (this.events_log.length > 45) this.events_log.pop();
    }

    _siteEffPct(tile, btype) {
      if (btype === "wind") return Math.round(Math.min(260, Math.pow(tile.wind_mult, 2.4) * 100));
      if (btype === "pv") return Math.round(tile.solar_mult * 100);
      if (btype === "hydro" || btype === "pumped_hydro") return Math.round(tile.hydro_mult * 100);
      return 100;
    }

    _resolveHydroRegime() {
      if (["wet", "normal", "dry"].includes(this.hydro_regime)) return this.hydro_regime;
      if (this.app_mode === "game" && this.day <= DAY_PROFILES.length) {
        return DAY_PROFILES[this.day - 1].hydro_hint;
      }
      return SEASONS[this.season].default_hydro_regime;
    }

    _applyRecommendedRoles(silent = false) {
      const eff = this._resolveHydroRegime();
      this.effective_hydro_regime = eff;
      Object.values(this.nodes).forEach((n) => {
        if (n.unit_role === "manual" || n.manual_p) return;
        if (n.btype === "hydro") n.unit_role = eff === "wet" ? "baseload" : "peaking";
        else if (n.btype === "gt") n.unit_role = eff === "dry" ? "baseload" : "peaking";
        else if (n.btype === "pumped_hydro" || n.btype === "bess") n.unit_role = "peaking";
      });
      if (!silent) {
        if (eff === "wet") this._log("NORMAL", "🌊 涨水期：自动分工 -> 水电【扛基荷】、燃机【担调峰】");
        else if (eff === "dry") this._log("WARNING", "🏜 枯水期：自动分工 -> 燃机【扛基荷】、水电【转调峰调频】");
        else this._log("NORMAL", "⚖ 平水期：水电与燃机均衡配合。");
      }
    }

    _makeNode(x, y, btype, extra = {}) {
      const tile = this.tiles[y][x];
      const meta = BUILDING_CATALOG[btype];
      return {
        id: this._nodeId(x, y),
        x, y, btype,
        level: extra.level || 1,
        extra_tiles: Array.isArray(extra.extra_tiles) ? extra.extra_tiles.map((t) => ({ x: Number(t.x), y: Number(t.y) })) : [],
        label: extra.label || meta.name,
        capex_wan: extra.capex_wan !== undefined ? extra.capex_wan : Math.round(meta.capex_wan * tile.cost_mult),
        site_eff_pct: this._siteEffPct(tile, btype),
        output_kw: 0, avail_kw: 0, demand_kw: 0, served_kw: 0, shed_kw: 0, dr_kw: 0,
        soc: extra.soc !== undefined ? extra.soc : (btype === "hydro" || btype === "pumped_hydro" ? 0.62 : 0.55),
        inflow_kw: 0, spillage_kw: 0,
        gt_prev_kw: btype === "gt" ? 120 : 0,
        cloud_shade: 0, powered: true, island_id: 0,
        q_kvar: 0, q_demand_kvar: 0, voltage_pu: 1.0, voltage_status: "OK",
        unit_role: extra.unit_role || "peaking",
        manual_p: !!extra.manual_p,
        p_set_kw: extra.p_set_kw !== undefined ? extra.p_set_kw : 150,
        q_set_kvar: extra.q_set_kvar !== undefined ? extra.q_set_kvar : 0,
        tap_steps: extra.tap_steps !== undefined ? extra.tap_steps : 0,
        oltc_tap: extra.oltc_tap !== undefined ? extra.oltc_tap : 1.0,
      };
    }

    setAppMode(mode) {
      if (mode !== "game" && mode !== "pro") return this.getState();
      const prevMode = this.app_mode;
      this.app_mode = mode;
      this.game_over = null;
      this.pending_day_report = null;
      if (mode === "pro" && prevMode === "game" && this.step_idx <= 2 && this.day === 1 && this.mission_idx === 0) {
        this.generateNewTerrain(this.terrain_preset, this.terrain_seed, true, this.map_size_id);
      }
      this._log("NORMAL", mode === "game" ? "🎮 已切换至【游戏经营模式】：从传统水火配网起步，完成任务解锁新能源与 35kV 科技！" : "🔬 已切换至【专业研究模式】：全科技解锁、无限资金自由实验，开放完整 AC-NR 潮流！");
      this._solveCurrentSnapshot(false);
      return this.getState();
    }

    startNewGame({ city_scale = "city", difficulty = "normal", realism = "standard", terrain_preset = "canyon_hydro", seed = null }) {
      this.app_mode = "game";
      this.city_scale = CITY_SCALES[city_scale] ? city_scale : "city";
      this.difficulty = DIFFICULTIES[difficulty] ? difficulty : "normal";
      this.realism = REALISM_TIERS[realism] ? realism : "standard";
      const sc = CITY_SCALES[this.city_scale];
      const df = DIFFICULTIES[this.difficulty];

      this.day = 1;
      this.endless_mode = false;
      this.pending_day_report = null;
      this.game_over = null;
      this.unlock_tier = 0;
      this.mission_idx = 0;
      this.completed_missions = [];
      this.stats_line_upgrades = 0;
      this.stats_lv2_upgrades = 0;
      this.last_game_event = null;
      this.cash_wan = roundN(sc.base_cash_wan * df.cash_mult, 1);
      this.total_profit_wan = 0;
      this.season = "summer";
      this.hydro_regime = "auto";
      this.op_mode = "normal";
      this.oni = DAY_PROFILES[0].oni;

      const useSeed = seed !== null && seed !== undefined ? Number(seed) : Math.floor(Math.random() * 9000) + 100;
      this.generateNewTerrain(terrain_preset, useSeed, true, sc.map_size_id);
      this._resetDailyLedger();
      this._log("NORMAL", `🎮 新局开启！${sc.name} · ${df.name} · ${REALISM_TIERS[this.realism].name} · 启动资金 ¥${this.cash_wan}万`);
      this._log("WARNING", "🚨 紧急任务：市第一医院与 CBD 尚未通电！按 [8] 选「⚡拉电线」接入变电站即可点亮全城领 +¥65万！");
      return this.getState();
    }

    _resetDailyLedger() {
      this.day_revenue_wan = 0;
      this.day_fuel_om_wan = 0;
      this.day_loss_wan = 0;
      this.day_loss_kwh = 0;
      this.day_penalty_wan = 0;
      this.day_shed_kwh = 0;
      this.day_green_kwh = 0;
      this.day_total_kwh = 0;
    }

    proceedNextDay() {
      if (this.game_over && this.game_over.reason === "victory") {
        this.endless_mode = true;
        this.game_over = null;
      }
      this.pending_day_report = null;
      this.day += 1;
      this.step_idx = 0;
      this._resetDailyLedger();

      if (this.day <= DAY_PROFILES.length) {
        const dp = DAY_PROFILES[this.day - 1];
        this.oni = dp.oni;
        this._applyRecommendedRoles(false);
        this._log("WARNING", `📅 ${dp.title}：${dp.brief}`);
      } else {
        // 无尽模式：每 2 天轮转一次四季，厄尔尼诺随机起伏！
        const order = ["spring", "summer", "autumn", "winter"];
        this.season = order[(Math.floor((this.day - 1) / 2)) % 4];
        this.oni = roundN(1.5 + ((this.day * 7) % 16) * 0.1, 1);
        this._applyRecommendedRoles(false);
        this._log("NORMAL", `♾️ 无尽经营 Day ${this.day}（${SEASONS[this.season].name}，ONI +${this.oni}℃）开始！`);
      }
      this._solveCurrentSnapshot(false);
      return this.getState();
    }

    generateNewTerrain(preset, seed, autoPopulate = true, mapSizeId = null, cols = null, rows = null) {
      if (mapSizeId && MAP_SIZES[mapSizeId]) {
        this.map_size_id = mapSizeId;
        this.cols = MAP_SIZES[mapSizeId].cols;
        this.rows = MAP_SIZES[mapSizeId].rows;
      } else if (cols && rows) {
        this.cols = clip(Math.round(cols), 10, 26);
        this.rows = clip(Math.round(rows), 8, 20);
        const m = Object.values(MAP_SIZES).find((s) => s.cols === this.cols && s.rows === this.rows);
        this.map_size_id = m ? m.id : "custom";
      }
      if (preset && TERRAIN_PRESETS[preset]) this.terrain_preset = preset;
      if (seed !== undefined && seed !== null) this.terrain_seed = Math.floor(seed);

      const res = generateDemTerrain(this.cols, this.rows, this.terrain_preset, this.terrain_seed);
      this.vertex_elev = res.vertexElev;
      this.tiles = res.tiles;
      this.river_path = res.riverPath;
      this.urban_candidates = res.urbanList;

      this.nodes = {};
      this.lines = {};
      this._line_seq = 1;
      if (autoPopulate) {
        if (this.app_mode === "game") this._populateGameStarterCity();
        else this._populateSmartDefaultCity();
      } else {
        this._placeOnlyUrbanLoads();
      }

      this.resetSimulationOnly();
      return this.getState();
    }

    _placeOnlyUrbanLoads() {
      const targetCnt = CITY_SCALES[this.city_scale] ? CITY_SCALES[this.city_scale].load_count : 4;
      const rng = mulberry32(this.terrain_seed + 777);
      // 轻度洗牌候选盆地地块，让每局用电侧分布合理随机且彼此拉开间距
      const pool = [...this.urban_candidates];
      for (let i = Math.min(pool.length - 1, 14); i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
      }
      const chosen = [];
      for (const [ux, uy] of pool) {
        if (chosen.every(([cx, cy]) => Math.hypot(ux - cx, uy - cy) >= 2.1)) chosen.push([ux, uy]);
        if (chosen.length === targetCnt) break;
      }
      for (const [ux, uy] of this.urban_candidates) {
        if (chosen.length === targetCnt) break;
        if (!chosen.some(([cx, cy]) => cx === ux && cy === uy)) chosen.push([ux, uy]);
      }

      const templates = [
        ["hospital", "市第一医院"],
        ["commercial", "CBD 商业中心"],
        ["residential", "东湖居民区"],
        ["residential", "南岸高密社区"],
        ["commercial", "高新科创园"],
        ["residential", "滨江新城社区"],
      ];
      chosen.forEach(([ux, uy], i) => {
        const [bt, lbl] = templates[i % templates.length];
        const nd = this._makeNode(ux, uy, bt, { label: lbl, capex_wan: 0 });
        this.nodes[nd.id] = nd;
      });
    }

    // 游戏模式专属：半成品抢修接通开局（传统水火起步，医院与 CBD 待玩家亲手拉线点亮！）
    _populateGameStarterCity() {
      this._placeOnlyUrbanLoads();
      const used = new Set(Object.values(this.nodes).map((n) => `${n.x}_${n.y}`));
      const allTiles = this.tiles.flat();

      // 1. 传统常规主力：1 座峡谷水电 + 1 座燃机（大都市 2 座燃机）
      const rivs = allTiles.filter((t) => t.is_river && !used.has(`${t.x}_${t.y}`)).sort((a, b) => b.head_m - a.head_m);
      let hydroNode = null;
      if (rivs.length) {
        const h = rivs[0];
        hydroNode = this._makeNode(h.x, h.y, "hydro", { label: `老峡谷水电 (ΔH=${h.head_m.toFixed(0)}m)`, p_set_kw: 200, q_set_kvar: 25 });
        this.nodes[hydroNode.id] = hydroNode; used.add(`${h.x}_${h.y}`);
      }

      const gts = allTiles.filter((t) => !t.is_river && t.biome !== "urban" && t.slope_deg <= 15 && !used.has(`${t.x}_${t.y}`) && t.x >= 1 && t.x <= this.cols - 6)
        .sort((a, b) => (Math.abs(a.y - this.rows / 2) + Math.abs(a.x - 4.0)) - (Math.abs(b.y - this.rows / 2) + Math.abs(b.x - 4.0)));
      const gtNodes = [];
      if (gts.length) {
        const g = gts[0];
        const nd = this._makeNode(g.x, g.y, "gt", { label: "1# 燃气电厂", p_set_kw: 220, q_set_kvar: 40 });
        this.nodes[nd.id] = nd; used.add(`${g.x}_${g.y}`); gtNodes.push(nd);
      }
      if (this.city_scale === "metro" && gts.length > 2) {
        const g2 = gts.find((t) => !used.has(`${t.x}_${t.y}`) && Math.hypot(t.x - gts[0].x, t.y - gts[0].y) >= 2.2);
        if (g2) {
          const nd = this._makeNode(g2.x, g2.y, "gt", { label: "2# 燃气电厂", p_set_kw: 200, q_set_kvar: 30 });
          this.nodes[nd.id] = nd; used.add(`${g2.x}_${g2.y}`); gtNodes.push(nd);
        }
      }

      // 2. 东城入口中心主变电站 + 1 组并联电容
      const mids = allTiles.filter((t) => !t.is_river && t.slope_deg <= 18 && !used.has(`${t.x}_${t.y}`) && t.x >= this.cols - 8 && t.x <= this.cols - 3)
        .sort((a, b) => (Math.abs(a.x - (this.cols - 5)) + Math.abs(a.y - this.rows * 0.5)) - (Math.abs(b.x - (this.cols - 5)) + Math.abs(b.y - this.rows * 0.5)));
      let subNode = null, capNode = null;
      if (mids.length) {
        const sp = mids[0];
        subNode = this._makeNode(sp.x, sp.y, "substation", { label: "中心主变电站" });
        this.nodes[subNode.id] = subNode; used.add(`${sp.x}_${sp.y}`);
        const cp = mids.find((t) => !used.has(`${t.x}_${t.y}`) && Math.hypot(t.x - sp.x, t.y - sp.y) >= 1.5);
        if (cp) {
          capNode = this._makeNode(cp.x, cp.y, "capacitor", { label: "城东并联电容组", tap_steps: 1 });
          this.nodes[capNode.id] = capNode; used.add(`${cp.x}_${cp.y}`);
        }
      }

      // 3. 仅接通：电厂 -> 变电站 -> 居民区（故意把「市第一医院」和「CBD 商业中心」留作黑灯待玩家亲手拉线点亮！）
      if (subNode) {
        if (hydroNode) {
          this.addLine(hydroNode.id, subNode.id, true, true, true);
          this.addLine(hydroNode.id, subNode.id, true, true, true); // 主跨河水电双回保证起步稳定
        }
        gtNodes.forEach((g) => this.addLine(g.id, subNode.id, true, true, true));
        if (capNode) this.addLine(capNode.id, subNode.id, true, true, true);
        if (hydroNode && gtNodes[0]) this.addLine(hydroNode.id, gtNodes[0].id, true, true, true);

        const loads = Object.values(this.nodes).filter((n) => BUILDING_CATALOG[n.btype].category === "load");
        const darkTargets = loads.filter((n) => n.btype === "hospital" || n.btype === "commercial").slice(0, 2);
        const darkIds = new Set(darkTargets.map((n) => n.id));
        loads.forEach((ld) => {
          if (!darkIds.has(ld.id)) {
            this.addLine(subNode.id, ld.id, true, true, true);
          }
        });
      }
      this._applyRecommendedRoles(true);
      this._evaluateStaticConnectivity();
      this._solveCurrentSnapshot(false);
    }

    _isBuildingUnlocked(btype) {
      if (this.app_mode !== "game") return true;
      for (let t = 0; t <= this.unlock_tier; t++) {
        if (TECH_TIERS[t] && TECH_TIERS[t].unlocks_buildings.includes(btype)) return true;
      }
      return false;
    }

    _isFeatureUnlocked(feat) {
      if (this.app_mode !== "game") return true;
      for (let t = 0; t <= this.unlock_tier; t++) {
        if (TECH_TIERS[t] && TECH_TIERS[t].unlocks_features.includes(feat)) return true;
      }
      return false;
    }

    _getUnlockMeta() {
      const bMap = {};
      Object.keys(BUILDING_CATALOG).forEach((k) => {
        if (BUILDING_CATALOG[k].category !== "load") bMap[k] = this._isBuildingUnlocked(k);
      });
      return {
        tier: this.app_mode === "game" ? this.unlock_tier : 3,
        tier_name: (TECH_TIERS[this.app_mode === "game" ? this.unlock_tier : 3] || TECH_TIERS[3]).name,
        buildings: bMap,
        features: {
          double_circuit: true,
          bundle: this._isFeatureUnlocked("bundle"),
          stepup35: this._isFeatureUnlocked("stepup35"),
          lv2_upgrade: this._isFeatureUnlocked("lv2_upgrade"),
        },
      };
    }

    _getMissionProgress() {
      const m = MISSION_CHAIN[this.mission_idx];
      if (!m) return null;
      const nodeList = Object.values(this.nodes);
      const loads = nodeList.filter((n) => BUILDING_CATALOG[n.btype].category === "load");
      let cur = 0, target = 1, done = false;

      if (m.id === "m1_lightup") {
        target = Math.max(1, loads.length);
        cur = loads.filter((n) => n.powered).length;
        done = cur >= target;
      } else if (m.id === "m2_green") {
        target = 1;
        cur = nodeList.filter((n) => (n.btype === "pv" || n.btype === "wind") && Object.values(this.lines).some((l) => !l.tripped && (l.u === n.id || l.v === n.id))).length;
        done = cur >= 1;
      } else if (m.id === "m3_loss") {
        target = 1;
        cur = this.stats_line_upgrades;
        done = cur >= 1;
      } else if (m.id === "m4_storage") {
        target = 1;
        cur = nodeList.filter((n) => (n.btype === "bess" || n.btype === "pumped_hydro") && Object.values(this.lines).some((l) => !l.tripped && (l.u === n.id || l.v === n.id))).length;
        done = cur >= 1;
      } else if (m.id === "m5_upgrade") {
        target = 1;
        cur = this.stats_lv2_upgrades;
        done = cur >= 1;
      } else if (m.id === "m6_survive") {
        target = this.target_days;
        cur = Math.min(this.target_days, this.day);
        done = this.endless_mode || (this.game_over && this.game_over.reason === "victory");
      }

      return { ...m, cur: Math.min(cur, target), target, done, index: this.mission_idx, total: MISSION_CHAIN.length };
    }

    _checkMissionCompletion() {
      if (this.app_mode !== "game") return;
      for (let guard = 0; guard < 3; guard++) {
        const prog = this._getMissionProgress();
        if (!prog || !prog.done || prog.id === "m6_survive") break;

        this.cash_wan = roundN(this.cash_wan + prog.reward_wan, 1);
        this.completed_missions.push(prog.id);
        let unlockedMsg = "";
        if (prog.unlock_tier !== null && prog.unlock_tier > this.unlock_tier) {
          this.unlock_tier = prog.unlock_tier;
          unlockedMsg = ` · 解锁【${TECH_TIERS[this.unlock_tier].name}】：${prog.unlock_text}`;
        }
        this.last_game_event = {
          seq: ++this.last_event_seq,
          kind: "mission_done",
          title: `🎯 任务达成：${prog.title}`,
          reward_wan: prog.reward_wan,
          unlock_text: prog.unlock_text || "",
          tier_name: prog.unlock_tier !== null ? TECH_TIERS[prog.unlock_tier].name : "",
        };
        this._log("NORMAL", `🎉 完成目标「${prog.title}」，获奖励 +¥${prog.reward_wan}万${unlockedMsg}！`);
        this.mission_idx = Math.min(MISSION_CHAIN.length - 1, this.mission_idx + 1);
      }
    }

    _populateSmartDefaultCity() {
      this._placeOnlyUrbanLoads();
      const used = new Set(Object.values(this.nodes).map((n) => `${n.x}_${n.y}`));
      const allTiles = this.tiles.flat();

      const rivs = allTiles.filter((t) => t.is_river && !used.has(`${t.x}_${t.y}`)).sort((a, b) => b.head_m - a.head_m);
      if (rivs.length) {
        const h = rivs[0];
        const nd = this._makeNode(h.x, h.y, "hydro", { label: `峡谷水电 (ΔH=${h.head_m.toFixed(0)}m)`, p_set_kw: 200, q_set_kvar: 30 });
        this.nodes[nd.id] = nd; used.add(`${h.x}_${h.y}`);
      }
      const winds = allTiles.filter((t) => !t.is_river && t.biome !== "urban" && !used.has(`${t.x}_${t.y}`) && t.x <= this.cols - 6).sort((a, b) => b.wind_mult - a.wind_mult);
      if (winds.length) {
        const w = winds[0];
        const nd = this._makeNode(w.x, w.y, "wind", { label: `山脊风电 (${w.elevation_m.toFixed(0)}m)` });
        this.nodes[nd.id] = nd; used.add(`${w.x}_${w.y}`);
      }
      const pvs = allTiles.filter((t) => !t.is_river && t.biome !== "urban" && t.slope_deg <= 20 && !used.has(`${t.x}_${t.y}`) && t.x <= this.cols - 6).sort((a, b) => b.solar_mult - a.solar_mult);
      const pvPicked = [];
      for (const t of pvs) {
        if (pvPicked.every((p) => Math.hypot(t.x - p.x, t.y - p.y) >= 3.2)) pvPicked.push(t);
        if (pvPicked.length === 2) break;
      }
      pvPicked.forEach((t, idx) => {
        const nd = this._makeNode(t.x, t.y, "pv", { label: `向阳光伏${idx + 1}期` });
        this.nodes[nd.id] = nd; used.add(`${t.x}_${t.y}`);
      });

      const gts = allTiles.filter((t) => !t.is_river && t.biome !== "urban" && t.slope_deg <= 15 && !used.has(`${t.x}_${t.y}`) && t.x >= 1 && t.x <= this.cols - 6)
        .sort((a, b) => (Math.abs(a.y - this.rows / 2) + Math.abs(a.x - 3.5)) - (Math.abs(b.y - this.rows / 2) + Math.abs(b.x - 3.5)));
      if (gts.length) {
        const g = gts[0];
        const nd = this._makeNode(g.x, g.y, "gt", { label: "1# 燃气电厂", p_set_kw: 180, q_set_kvar: 40 });
        this.nodes[nd.id] = nd; used.add(`${g.x}_${g.y}`);
      }
      // 大都市规模多送 1 台初始燃机保证开局可运行
      if (this.city_scale === "metro" && gts.length > 2) {
        const g2 = gts.find((t) => !used.has(`${t.x}_${t.y}`) && Math.hypot(t.x - gts[0].x, t.y - gts[0].y) >= 2.2);
        if (g2) {
          const nd = this._makeNode(g2.x, g2.y, "gt", { label: "2# 燃气电厂", p_set_kw: 160, q_set_kvar: 30 });
          this.nodes[nd.id] = nd; used.add(`${g2.x}_${g2.y}`);
        }
      }

      const mids = allTiles.filter((t) => !t.is_river && t.slope_deg <= 18 && !used.has(`${t.x}_${t.y}`) && t.x >= this.cols - 8 && t.x <= this.cols - 3)
        .sort((a, b) => (Math.abs(a.x - (this.cols - 5)) + Math.abs(a.y - this.rows * 0.5)) - (Math.abs(b.x - (this.cols - 5)) + Math.abs(b.y - this.rows * 0.5)));
      const hubs = [];
      [["bess", "枢纽储能站", 0], ["substation", "中心主变电站", 0], ["capacitor", "城东并联电容组", 1], ["reactor", "主网并联电抗器", 0]].forEach(([bt, lbl, tap]) => {
        const pick = mids.find((t) => !used.has(`${t.x}_${t.y}`) && hubs.every((h) => Math.hypot(t.x - h.x, t.y - h.y) >= 1.5));
        if (pick) {
          const nd = this._makeNode(pick.x, pick.y, bt, { label: lbl, tap_steps: tap });
          this.nodes[nd.id] = nd; used.add(`${pick.x}_${pick.y}`); hubs.push(pick);
        }
      });

      const list = Object.values(this.nodes);
      if (list.length >= 2) {
        const conn = new Set([list[0].id]);
        const rem = new Set(list.slice(1).map((n) => n.id));
        while (rem.size > 0) {
          let best = null, bd = 1e9;
          for (const u of conn) {
            const nu = this.nodes[u];
            for (const v of rem) {
              const nv = this.nodes[v];
              const d = Math.hypot(nu.x - nv.x, nu.y - nv.y);
              if (d < bd) { bd = d; best = [u, v]; }
            }
          }
          if (!best) break;
          this.addLine(best[0], best[1], true, true, true);
          conn.add(best[1]); rem.delete(best[1]);
        }
        const pairs = [];
        const crossPairs = [];
        const midX = this.cols * 0.48;
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const u = list[i], v = list[j];
            const exists = Object.values(this.lines).some((l) => (l.u === u.id && l.v === v.id) || (l.u === v.id && l.v === u.id));
            if (!exists) {
              const d = Math.hypot(u.x - v.x, u.y - v.y);
              if ((u.x < midX && v.x >= midX) || (v.x < midX && u.x >= midX)) {
                if (d <= this.cols * 0.62) crossPairs.push([d, u.id, v.id]);
              } else if (d <= 5.0) {
                pairs.push([d, u.id, v.id]);
              }
            }
          }
        }
        crossPairs.sort((a, b) => a[0] - b[0]);
        crossPairs.slice(0, 2).forEach(([, u, v]) => this.addLine(u, v, true, true, true));
        pairs.sort((a, b) => a[0] - b[0]);
        pairs.slice(0, 3).forEach(([, u, v]) => this.addLine(u, v, true, true, true));
      }
      this._applyRecommendedRoles(true);
      // 检查初始静稳断面：若某条核心跨区干线开局即超载，自动预配为双回主干线，保证 Day 1 温和可玩
      this._evaluateStaticConnectivity();
      this._solveCurrentSnapshot(false);
      Object.values(this.lines).forEach((l) => {
        if (!l.upgraded && l.loading_pct > 82) {
          this.addLine(l.u, l.v, true, true, true);
        }
      });
    }

    resetSimulationOnly() {
      this.step_idx = 0;
      this.frequency_hz = 50.0;
      this.v_min_pu = 1.0; this.v_max_pu = 1.0;
      this.heat_boost_steps = 0; this.wind_lull_steps = 0;
      this.total_cost_yuan = 0; this.total_shed_kwh = 0; this.total_spillage_kwh = 0;
      this.max_freq_dev_hz = 0; this.trip_count = 0;
      this.total_loss_kw = 0; this.loss_rate_pct = 0;
      this.pf_solver = "FDLF"; this.ac_converged = true; this.ac_iters = 0;
      this.ac_max_mismatch = 0; this.ac_worst_bus = ""; this.uvls_shed_kw = 0;
      this.freq_history = []; this.events_log = [];
      this.pending_day_report = null;
      this.game_over = null;
      this.clouds = [{ id: "c_init_1", x: -1.5, y: 2.2, vx: 0.15, vy: 0.05, radius: 2.5, density: 0.78 }];
      Object.values(this.nodes).forEach((n) => {
        n.soc = n.btype === "hydro" || n.btype === "pumped_hydro" ? 0.62 : 0.55;
        n.inflow_kw = 0; n.spillage_kw = 0;
        n.gt_prev_kw = n.btype === "gt" ? 120 : 0;
        n.output_kw = 0; n.q_kvar = 0; n.voltage_pu = 1.0; n.voltage_status = "OK";
        n.shed_kw = 0; n.dr_kw = 0; n.powered = true; n.cloud_shade = 0;
      });
      Object.values(this.lines).forEach((l) => {
        l.flow_kw = 0; l.q_flow_kvar = 0; l.loading_pct = 0; l.overload_ticks = 0; l.tripped = false;
      });
      this._applyRecommendedRoles(true);
      this._evaluateStaticConnectivity();
      return this.getState();
    }

    clearPowerAssets() {
      let refund = 0;
      const keep = {};
      Object.values(this.nodes).forEach((n) => {
        if (BUILDING_CATALOG[n.btype].category === "load") keep[n.id] = n;
        else refund += n.capex_wan * 0.7;
      });
      Object.values(this.lines).forEach((l) => (refund += l.capex_wan * 0.7));
      if (this.app_mode === "game") this.cash_wan = roundN(this.cash_wan + refund, 1);
      this.nodes = keep;
      this.lines = {};
      this.resetSimulationOnly();
      this._log("WARNING", this.app_mode === "game" ? `已清空全部自建电源与线路，按 70% 折旧回收 ¥${roundN(refund, 1)}万！` : "已清空全部电源与线路，自由从零建网！");
      return this.getState();
    }

    _spendCash(costWan, label) {
      if (this.app_mode !== "game") return { ok: true };
      if (this.cash_wan < costWan - 0.01) {
        return { ok: false, error: `资金不足！${label} 需要 ¥${costWan}万，当前仅有 ¥${this.cash_wan.toFixed(1)}万` };
      }
      this.cash_wan = roundN(this.cash_wan - costWan, 1);
      return { ok: true };
    }

    setSeasonAndMode({ season, hydro_regime, op_mode, oni, controller_mode, realism }) {
      let hydroChanged = false;
      if (season && SEASONS[season]) {
        this.season = season;
        if (this.hydro_regime === "auto") hydroChanged = true;
      }
      if (hydro_regime && HYDRO_REGIMES[hydro_regime]) { this.hydro_regime = hydro_regime; hydroChanged = true; }
      if (hydroChanged) this._applyRecommendedRoles(false);
      if (op_mode && OP_MODES[op_mode]) this.op_mode = op_mode;
      if (oni !== undefined && oni !== null) this.oni = clip(Number(oni), 0, 3.5);
      if (controller_mode === "pid" || controller_mode === "mpc") this.controller_mode = controller_mode;
      if (realism && REALISM_TIERS[realism]) {
        this.realism = realism;
        this._log("NORMAL", `切换电气硬核度 -> ${REALISM_TIERS[realism].name}`);
      }
      this._solveCurrentSnapshot(false);
      return this.getState();
    }

    _getNodeOccupyingTile(x, y, ignoreNodeId = null) {
      for (const n of Object.values(this.nodes)) {
        if (ignoreNodeId && n.id === ignoreNodeId) continue;
        if (n.x === x && n.y === y) return n;
        if (n.extra_tiles && n.extra_tiles.some((et) => et.x === x && et.y === y)) return n;
      }
      return null;
    }

    _isTileValidForExpansion(btype, tile) {
      if (!tile) return false;
      const meta = BUILDING_CATALOG[btype];
      if (!meta) return false;
      if (btype === "hydro") return !!tile.is_river;
      if (btype === "pumped_hydro") return !!tile.is_river || tile.slope_deg <= 32;
      return !tile.is_river && tile.slope_deg <= meta.max_slope;
    }

    _findBestExpansionTile(btype, x, y, ignoreNodeId = null) {
      const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
      const cands = [];
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= this.cols || ny < 0 || ny >= this.rows) continue;
        if (this._getNodeOccupyingTile(nx, ny, ignoreNodeId)) continue;
        const t = this.tiles[ny][nx];
        if (!this._isTileValidForExpansion(btype, t)) continue;
        // 评分：优先低坡度 + 优质资源（光伏偏阳坡、水电偏高水头），避免挤占核心城区
        let score = t.slope_deg * 1.2 + (t.biome === "urban" ? 6 : 0);
        if (btype === "pv") score -= t.solar_mult * 15;
        if (btype === "hydro" || btype === "pumped_hydro") score -= t.head_m * 0.4;
        cands.push({ x: nx, y: ny, score });
      }
      if (!cands.length) return null;
      cands.sort((a, b) => a.score - b.score);
      return { x: cands[0].x, y: cands[0].y };
    }

    upgradeNode(nodeId) {
      if (!this._isFeatureUnlocked("lv2_upgrade")) {
        return { ok: false, error: "🔒 需完成「⚡ 电网降损增容改造」任务解锁【大型抽蓄与存量 Lv.2 技改】！" };
      }
      const n = this.nodes[nodeId];
      if (!n) return { ok: false, error: "节点不存在" };
      const meta = BUILDING_CATALOG[n.btype];
      if (!meta || !meta.upgrade) return { ok: false, error: "该设施不支持技改升级" };
      if (n.level >= 2) return { ok: false, error: "该设施已完成 Lv.2 技改升级" };

      let expTile = null;
      if (meta.upgrade.expand_on_upgrade) {
        expTile = this._findBestExpansionTile(n.btype, n.x, n.y, n.id);
        if (!expTile) {
          return {
            ok: false,
            error: `⛔ 「${n.label}」周边无可用扩建空地！Lv.2 需相邻 1 格${n.btype === "hydro" ? "河道" : "平地"}，请先拆除邻格设施腾地或另选空地建新站。`,
          };
        }
      }

      const tile = this.tiles[n.y][n.x];
      const costWan = Math.round(meta.capex_wan * tile.cost_mult * meta.upgrade.cost_ratio);
      const pay = this._spendCash(costWan, `技改升级 ${n.label}`);
      if (!pay.ok) return pay;

      n.level = 2;
      if (expTile) n.extra_tiles = [expTile];
      n.capex_wan += costWan;
      this.stats_lv2_upgrades++;
      this._solveCurrentSnapshot(false);
      const expMsg = expTile ? `，二期扩建占地至 1×2（邻格 ${expTile.x},${expTile.y}）` : "（原地立体扩容）";
      this._log("NORMAL", `⬆️ ${n.label} 完成「${meta.upgrade.name}」Lv.2${expMsg}（花费 ¥${costWan}万）！`);
      this._checkMissionCompletion();
      return { ok: true, cost_wan: costWan, expand_tile: expTile, state: this.getState() };
    }

    updateNodeControl({ node_id, unit_role, manual_p, p_set_kw, q_set_kvar, tap_steps, oltc_tap }) {
      const n = this.nodes[node_id];
      if (!n) return { ok: false, error: "节点不存在" };
      const meta = BUILDING_CATALOG[n.btype];
      if (["baseload", "peaking", "manual"].includes(unit_role)) {
        n.unit_role = unit_role;
        n.manual_p = unit_role === "manual";
      }
      if (manual_p !== undefined && manual_p !== null) {
        n.manual_p = !!manual_p;
        if (n.manual_p) n.unit_role = "manual";
        else if (n.unit_role === "manual") n.unit_role = "peaking";
      }
      if (p_set_kw !== undefined && p_set_kw !== null) {
        const mult = (n.level === 2 && meta.upgrade && meta.upgrade.power_mult) ? meta.upgrade.power_mult : 1.0;
        const lim = (meta.rated_kw || 320) * mult * 1.6;
        n.p_set_kw = (n.btype === "bess" || n.btype === "pumped_hydro") ? clip(Number(p_set_kw), -lim, lim) : clip(Number(p_set_kw), 0, lim);
      }
      if (q_set_kvar !== undefined && q_set_kvar !== null) {
        const ql = meta.q_max_kvar || 160;
        n.q_set_kvar = clip(Number(q_set_kvar), -ql, ql);
      }
      if (tap_steps !== undefined && tap_steps !== null && (n.btype === "capacitor" || n.btype === "reactor")) {
        n.tap_steps = clip(Math.round(tap_steps), 0, 3);
      }
      if (oltc_tap !== undefined && oltc_tap !== null && n.btype === "substation") {
        const lo = n.level === 2 ? 0.92 : 0.95;
        const hi = n.level === 2 ? 1.08 : 1.05;
        n.oltc_tap = roundN(clip(Number(oltc_tap), lo, hi), 3);
      }
      this._solveCurrentSnapshot(false);
      return { ok: true, state: this.getState() };
    }

    placeBuilding(x, y, btype) {
      if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) return { ok: false, error: "坐标超出地图范围" };
      const meta = BUILDING_CATALOG[btype];
      if (!meta) return { ok: false, error: "未知建筑类型" };
      if (meta.category === "load") return { ok: false, error: "用电侧（城市负荷）由系统开局分配，玩家仅负责建设与调度电网！" };
      if (!this._isBuildingUnlocked(btype)) {
        const reqT = TECH_TIERS.find((t) => t.unlocks_buildings.includes(btype));
        return { ok: false, error: `🔒 ${meta.name} 尚未解锁！完成前置任务进入【${reqT ? reqT.name : "下一阶段"}】即可解锁！` };
      }

      const tile = this.tiles[y][x];
      if ((btype === "hydro" || btype === "pumped_hydro") && !tile.is_river) return { ok: false, error: `${meta.name}只能建在蓝色河道格上！` };
      if (btype === "pumped_hydro" && tile.head_m < (meta.min_head_m || 22)) return { ok: false, error: `此处水头落差仅 ΔH=${tile.head_m.toFixed(1)}m，抽水蓄能需 ΔH≥22m！` };
      if (btype !== "hydro" && btype !== "pumped_hydro" && tile.is_river) return { ok: false, error: "河道水域仅支持建造水电站或抽水蓄能！" };
      if (tile.slope_deg > meta.max_slope) return { ok: false, error: `此处坡度 ${tile.slope_deg}° 过陡（${meta.name}上限 ${meta.max_slope}°）！` };

      const nid = this._nodeId(x, y);
      const occ = this._getNodeOccupyingTile(x, y);
      if (occ) {
        return { ok: false, error: occ.id === nid ? "该地块已有建筑，请先拆除或选择空地" : `该地块已被「${occ.label}」二期扩建区占用！` };
      }

      const costWan = Math.round(meta.capex_wan * tile.cost_mult);
      const pay = this._spendCash(costWan, `建造 ${meta.name}`);
      if (!pay.ok) return pay;

      const effReg = this._resolveHydroRegime();
      const defaultRole = (btype === "hydro" && effReg === "wet") || (btype === "gt" && effReg === "dry") ? "baseload" : "peaking";
      const extraLbl = (btype === "hydro" || btype === "pumped_hydro") ? `ΔH=${tile.head_m.toFixed(0)}m` : `${tile.elevation_m.toFixed(0)}m`;
      const nd = this._makeNode(x, y, btype, {
        label: `${meta.name}(${extraLbl})`,
        capex_wan: costWan,
        unit_role: defaultRole,
        tap_steps: (btype === "capacitor" || btype === "reactor") ? 2 : 0,
      });
      this.nodes[nid] = nd;

      // === 3D 地形「黄金选址暴击」检测与即时补贴奖励 ===
      let siteCrit = null;
      if (btype === "wind" && tile.wind_mult >= 1.25) {
        siteCrit = { title: "✨ 黄金风口暴击！", detail: `风能效率 ${nd.site_eff_pct}% · 选址补贴 +¥25万`, bonus_wan: 25, x, y };
      } else if (btype === "pv" && tile.solar_mult >= 1.12) {
        siteCrit = { title: "✨ 黄金阳坡暴击！", detail: `向阳效率 ${nd.site_eff_pct}% · 选址补贴 +¥20万`, bonus_wan: 20, x, y };
      } else if ((btype === "hydro" || btype === "pumped_hydro") && tile.head_m >= 36) {
        siteCrit = { title: "✨ 黄金高落差坝址！", detail: `水头 ΔH=${tile.head_m.toFixed(0)}m · 选址补贴 +¥30万`, bonus_wan: 30, x, y };
      }
      if (siteCrit) {
        if (this.app_mode === "game") this.cash_wan = roundN(this.cash_wan + siteCrit.bonus_wan, 1);
        this.last_game_event = { seq: ++this.last_event_seq, kind: "crit", ...siteCrit };
        this._log("NORMAL", `${siteCrit.title} 建造 ${meta.name}（${siteCrit.detail}）！`);
      } else {
        this._log("NORMAL", `新建 ${meta.name}（花费 ¥${costWan}万），请用「⚡拉电线」接入电网。`);
      }

      this._evaluateStaticConnectivity();
      this._checkMissionCompletion();
      return { ok: true, site_crit: siteCrit, state: this.getState() };
    }

    removeAt(x, y) {
      const node = this._getNodeOccupyingTile(x, y);
      if (!node) return { ok: false, error: "该地块没有建筑" };
      const nid = node.id;
      if (BUILDING_CATALOG[node.btype].category === "load") {
        return { ok: false, error: "城市用电负荷区不可拆除！你只能管理电网电源与线路。" };
      }

      let refund = node.capex_wan * 0.70;
      delete this.nodes[nid];
      let delCnt = 0;
      Object.keys(this.lines).forEach((lid) => {
        if (this.lines[lid].u === nid || this.lines[lid].v === nid) {
          refund += this.lines[lid].capex_wan * 0.70;
          delete this.lines[lid];
          delCnt++;
        }
      });
      refund = roundN(refund, 1);
      if (this.app_mode === "game") this.cash_wan = roundN(this.cash_wan + refund, 1);
      this._evaluateStaticConnectivity();
      this._solveCurrentSnapshot(false);
      this._log("WARNING", `拆除 ${node.label} 及 ${delCnt} 条线${this.app_mode === "game" ? `，70% 折旧回收 ¥${refund}万` : ""}。`);
      return { ok: true, state: this.getState() };
    }

    _recomputeLineParams(l) {
      let cap = 420;
      let r = l.base_resistance;
      let x = l.base_reactance;
      let ch = l.base_charging_kvar;
      if (l.upgraded) {
        cap *= 1.72; r *= 0.50; x *= 0.55; ch *= 1.60;
      }
      if (l.bundled) {
        cap *= 1.35; r *= 0.58; x *= 0.72; ch *= 1.15;
      }
      if (l.voltage_kv === 35) {
        // 35kV 升压主干线：电压提升 3.5 倍 -> 标幺阻抗与 I²R 线损骤降 ~86%（已计入端头变压器微损）
        cap *= 2.60; r *= 0.14; x *= 0.22; ch *= 1.35;
      }
      l.capacity_kw = Math.round(cap);
      l.resistance = roundN(r, 4);
      l.reactance = roundN(x, 4);
      l.charging_kvar = roundN(ch, 1);
    }

    _check35kVEligibility(l) {
      const nu = this.nodes[l.u], nv = this.nodes[l.v];
      if (!nu || !nv) return { ok: false, reason: "线路端点缺失", cost_wan: 0 };
      const tenKvOnly = new Set(["residential", "hospital", "capacitor", "reactor"]);
      const badEnds = [nu, nv].filter((n) => tenKvOnly.has(n.btype));
      if (badEnds.length > 0) {
        const names = badEnds.map((n) => n.label).join("、");
        return {
          ok: false,
          reason: `${names} 属于 10kV 配网受端/低压补偿，按现实规程不可直连 35kV 高压线！请经由「变电站」降压中继，或改用「双分裂导线」降损。`,
          cost_wan: 0,
        };
      }
      // 变电站自带 35kV 间隔；电厂/储能/35kV专变商业中心需加建升压/专变间隔费用
      const nonSubEnds = [nu, nv].filter((n) => n.btype !== "substation").length;
      const costWan = Math.round((l.base_capex_wan || l.capex_wan) * 1.15) + nonSubEnds * 14;
      return {
        ok: true,
        cost_wan: costWan,
        note: nonSubEnds === 0 ? "两端均为变电站枢纽（免升压间隔费）" : `含 ${nonSubEnds} 端自带升压/专变接口改造费`,
      };
    }

    addLine(u, v, silent = false, bypassDist = false, freeInit = false) {
      if (u === v || !this.nodes[u] || !this.nodes[v]) return { ok: false, error: "必须连接两个不同的有效节点" };
      for (const l of Object.values(this.lines)) {
        if ((l.u === u && l.v === v) || (l.u === v && l.v === u)) {
          if (!l.upgraded) {
            const upCost = Math.round((l.base_capex_wan || l.capex_wan) * 0.85);
            if (!freeInit) {
              const pay = this._spendCash(upCost, `升级双回线 ${l.id}`);
              if (!pay.ok) return pay;
            }
            l.upgraded = true;
            this._recomputeLineParams(l);
            l.capex_wan += upCost;
            l.tripped = false; l.overload_ticks = 0;
            if (!silent) {
              this._solveCurrentSnapshot(false);
              this._log("NORMAL", `线路 ${l.id} 升级双回线 (${l.capacity_kw}kW，花费 ¥${upCost}万)！`);
            }
            return { ok: true, upgraded: true, state: this.getState() };
          }
          return { ok: false, error: "两节点间已是双回加强线，可点击线路进行「双分裂导线」或「35kV升压」改造！" };
        }
      }

      const nu = this.nodes[u], nv = this.nodes[v];
      const dist = Math.hypot(nu.x - nv.x, nu.y - nv.y);
      const maxSpan = Math.max(7.2, roundN(this.cols * 0.48, 1));
      if (!bypassDist && dist > maxSpan) return { ok: false, error: `单跨输电线过长（>${maxSpan}格），请先建变电站中继！` };

      const elevDiff = roundN(Math.abs(this.tiles[nu.y][nu.x].elevation_m - this.tiles[nv.y][nv.x].elevation_m), 1);
      const slopePen = 1 + (elevDiff / 220) * 0.55;
      const capex = Math.round((12 + 3.5 * dist) * slopePen);
      if (!freeInit) {
        const pay = this._spendCash(capex, "架设输电线");
        if (!pay.ok) return pay;
      }

      const lid = `L${this._line_seq++}`;
      const baseR = roundN((0.024 + 0.015 * dist) * slopePen, 4);
      const baseX = roundN((0.04 + 0.022 * dist) * slopePen, 4);
      const baseCh = roundN(16 + 10.5 * dist, 1);
      const lineObj = {
        id: lid, u, v,
        voltage_kv: 10,
        bundled: false,
        upgraded: false,
        base_capex_wan: capex,
        capex_wan: capex,
        base_resistance: baseR,
        base_reactance: baseX,
        base_charging_kvar: baseCh,
        resistance: baseR,
        reactance: baseX,
        charging_kvar: baseCh,
        capacity_kw: 420,
        elev_diff_m: elevDiff,
        flow_kw: 0, q_flow_kvar: 0, loss_kw: 0, loss_pct: 0,
        loading_pct: 0, overload_ticks: 0, tripped: false,
      };
      this.lines[lid] = lineObj;
      this._evaluateStaticConnectivity();
      if (!silent) {
        this._solveCurrentSnapshot(false);
        this._log("NORMAL", `架设 10kV 输电线 ${lid}（跨高差 ${elevDiff.toFixed(0)}m，花费 ¥${capex}万）。`);
        this._checkMissionCompletion();
      }
      return { ok: true, state: this.getState() };
    }

    removeLine(lineId) {
      const l = this.lines[lineId];
      if (!l) return { ok: false, error: "线路不存在" };
      const refund = roundN(l.capex_wan * 0.70, 1);
      delete this.lines[lineId];
      if (this.app_mode === "game") this.cash_wan = roundN(this.cash_wan + refund, 1);
      this._evaluateStaticConnectivity();
      this._solveCurrentSnapshot(false);
      this._log("WARNING", `拆除输电线 ${lineId}${this.app_mode === "game" ? `，折旧回收 ¥${refund}万` : ""}。`);
      return { ok: true, state: this.getState() };
    }

    repairOrUpgradeLine(lineId, action = "repair") {
      const l = this.lines[lineId];
      if (!l) return { ok: false, error: "线路不存在" };
      if (action === "repair") {
        const repCost = 8;
        const pay = this._spendCash(repCost, `抢修线路 ${lineId}`);
        if (!pay.ok) return pay;
        l.tripped = false; l.overload_ticks = 0;
        this._evaluateStaticConnectivity();
        this._log("NORMAL", `⚡ 线路 ${lineId} 抢修合闸完成${this.app_mode === "game" ? `（抢修费 ¥${repCost}万）` : ""}！`);
      } else if (action === "upgrade") {
        if (l.upgraded) return { ok: false, error: "该线路已是双回加强线" };
        const upCost = Math.round((l.base_capex_wan || l.capex_wan) * 0.85);
        const pay = this._spendCash(upCost, `升级双回线 ${lineId}`);
        if (!pay.ok) return pay;
        l.upgraded = true;
        this._recomputeLineParams(l);
        l.capex_wan += upCost;
        l.tripped = false; l.overload_ticks = 0;
        this.stats_line_upgrades++;
        this._log("NORMAL", `⚡ 线路 ${lineId} 升级双回线（限额 ${l.capacity_kw}kW，电阻 -50%，花费 ¥${upCost}万）！`);
      } else if (action === "bundle") {
        if (!this._isFeatureUnlocked("bundle")) return { ok: false, error: "🔒 请先点亮黑灯城区解锁【新能源与双分裂导线】阶段！" };
        if (l.bundled) return { ok: false, error: "该线路已完成双分裂导线改造" };
        const bCost = Math.round((l.base_capex_wan || l.capex_wan) * 0.55);
        const pay = this._spendCash(bCost, `双分裂导线改造 ${lineId}`);
        if (!pay.ok) return pay;
        l.bundled = true;
        this._recomputeLineParams(l);
        l.capex_wan += bCost;
        l.tripped = false; l.overload_ticks = 0;
        this.stats_line_upgrades++;
        this._log("NORMAL", `🔀 线路 ${lineId} 完成双分裂导线改造（电阻 -42%、电抗 -28%、限额 ${l.capacity_kw}kW，花费 ¥${bCost}万）！`);
      } else if (action === "stepup35") {
        if (!this._isFeatureUnlocked("stepup35")) return { ok: false, error: "🔒 请先建成 1 座绿电并入网，解锁【35kV 高压主干与储能】阶段！" };
        if (l.voltage_kv === 35) return { ok: false, error: "该线路已是 35kV 升压主干线" };
        const chk = this._check35kVEligibility(l);
        if (!chk.ok) return { ok: false, error: chk.reason };
        const pay = this._spendCash(chk.cost_wan, `35kV 升压改造 ${lineId}`);
        if (!pay.ok) return pay;
        l.voltage_kv = 35;
        this._recomputeLineParams(l);
        l.capex_wan += chk.cost_wan;
        l.tripped = false; l.overload_ticks = 0;
        this.stats_line_upgrades++;
        this._log("NORMAL", `⚡ 线路 ${lineId} 升压至 35kV 主干线（线损暴降 ~86%、限额 ${l.capacity_kw}kW，花费 ¥${chk.cost_wan}万）！`);
      }
      this._solveCurrentSnapshot(false);
      this._checkMissionCompletion();
      return { ok: true, state: this.getState() };
    }

    triggerDisaster(kind) {
      if (kind === "cloud") {
        const cid = `c_${this._cloud_seq++}`;
        this.clouds.push({ id: cid, x: 0.2, y: 2.0 + (this._cloud_seq % 5) * 1.2, vx: 0.22, vy: 0.06, radius: 2.9, density: 0.84 });
        this._log("WARNING", "⛈ 超级强对流积雨云生成！正翻越山脊向光伏电站飘移...");
      } else if (kind === "heat") {
        this.heat_boost_steps = Math.max(this.heat_boost_steps, 18);
        this._log("WARNING", "🔥 厄尔尼诺极端热浪爆发（+4.5℃）！");
      } else if (kind === "wind_lull") {
        this.wind_lull_steps = Math.max(this.wind_lull_steps, 18);
        this._log("WARNING", "🌫 大气静稳锁死！全城风速跌至静稳！");
      } else if (kind === "line_fault") {
        const act = Object.values(this.lines).filter((l) => !l.tripped).sort((a, b) => b.loading_pct - a.loading_pct);
        if (act.length) {
          const t = act[0];
          t.tripped = true; t.flow_kw = 0; t.loading_pct = 0; this.trip_count++;
          this._evaluateStaticConnectivity();
          this._solveCurrentSnapshot(false);
          this._log("CRITICAL", `💥 雷击故障！重载线路 ${t.id} 突发跳闸断开！`);
        }
      }
      return this.getState();
    }

    _findIslands() {
      const adj = {};
      Object.keys(this.nodes).forEach((id) => (adj[id] = []));
      Object.values(this.lines).forEach((l) => {
        if (!l.tripped && adj[l.u] && adj[l.v]) { adj[l.u].push(l.v); adj[l.v].push(l.u); }
      });
      const visited = new Set(), islands = [];
      for (const nid of Object.keys(this.nodes)) {
        if (visited.has(nid)) continue;
        const comp = [], q = [nid];
        visited.add(nid);
        while (q.length) {
          const cur = q.shift(); comp.push(cur);
          for (const nb of adj[cur]) if (!visited.has(nb)) { visited.add(nb); q.push(nb); }
        }
        islands.push(comp);
      }
      return islands;
    }

    _evaluateStaticConnectivity() {
      const islands = this._findIslands();
      islands.forEach((comp, idx) => {
        const hasSrc = comp.some((nid) => ["gen", "storage"].includes(BUILDING_CATALOG[this.nodes[nid].btype].category));
        comp.forEach((nid) => {
          this.nodes[nid].island_id = idx;
          if (BUILDING_CATALOG[this.nodes[nid].btype].category === "load") this.nodes[nid].powered = hasSrc;
        });
      });
    }

    _updateWeatherAndClouds(advanceClouds = true) {
      const sea = SEASONS[this.season];
      const hr = (this.step_idx * 5) / 60;
      this.tou_price_now = touTariffYuan(hr);
      this.solar_clear_factor = (hr >= sea.day_start && hr <= sea.day_end)
        ? Math.max(0, Math.sin((Math.PI * (hr - sea.day_start)) / (sea.day_end - sea.day_start)) * sea.solar_mult)
        : 0;

      const oniScale = this.season === "summer" ? 4.2 : (this.season === "winter" ? 1.8 : 2.4);
      const oniBump = Math.max(0, this.oni - 0.3) * oniScale;
      const heatExtra = this.heat_boost_steps > 0 ? 4.5 : 0;
      this.temperature_c = roundN(sea.base_temp_c + oniBump + sea.temp_swing_c * Math.sin((Math.PI * (hr - 8.5)) / 12) + heatExtra, 1);

      let bw = (7.6 + 1.8 * Math.cos(((hr - 3) * Math.PI) / 12)) * sea.wind_mult;
      if (this.season === "summer" && this.oni >= 1.8 && hr >= 17.5 && hr <= 22.5) bw *= 0.4;
      if (this.wind_lull_steps > 0) bw = 1.2;
      this.wind_speed_ms = roundN(Math.max(0.6, bw), 1);

      const eff = this._resolveHydroRegime();
      this.effective_hydro_regime = eff;
      const baseInf = HYDRO_REGIMES[eff].inflow_ratio;
      const natWave = 1 + 0.08 * Math.sin(this.step_idx * 0.09 + this.terrain_seed);
      const oniDr = eff !== "wet" ? Math.max(0.68, 1 - Math.max(0, this.oni - 1.2) * 0.14) : Math.max(0.88, 1 - Math.max(0, this.oni - 2.0) * 0.08);
      this.inflow_ratio_now = roundN(baseInf * natWave * oniDr, 2);

      if (advanceClouds) {
        const diff = DIFFICULTIES[this.difficulty] || DIFFICULTIES.normal;
        const spawnSteps = diff.cloud_freq >= 1.3 ? [115, 145, 175, 200] : diff.cloud_freq <= 0.7 ? [156] : [132, 166, 194];
        if (this.oni >= 1.1 && spawnSteps.includes(this.step_idx)) {
          const cid = `c_auto_${this._cloud_seq++}`;
          this.clouds.push({ id: cid, x: -1.2, y: 1.8 + (this._cloud_seq % Math.max(3, this.rows - 3)) * 1.2, vx: 0.21, vy: 0.05, radius: 3.0, density: 0.80 });
          this._log("WARNING", "⛈ 强对流云团正翻越山地移入上空，局部光伏即将骤降！");
        }
        this.clouds = this.clouds.filter((c) => {
          c.x += c.vx; c.y += c.vy;
          return c.x >= -3 && c.x <= this.cols + 3.5 && c.y >= -3 && c.y <= this.rows + 3.5;
        });
        if (this.heat_boost_steps > 0) this.heat_boost_steps--;
        if (this.wind_lull_steps > 0) this.wind_lull_steps--;
      }
    }

    // 完整极坐标交流牛顿-拉夫逊法 (参考 PYPOWER newtonpf.py / makeYbus.py)
    _runACNewtonRaphson(comp, islandLines, idxMap, slackIdx, Pspec, Qspec, vSlack) {
      const n = comp.length;
      const Sbase = 1000.0;
      const G = Array.from({ length: n }, () => new Array(n).fill(0));
      const B = Array.from({ length: n }, () => new Array(n).fill(0));

      for (const l of islandLines) {
        const u = idxMap[l.u], v = idxMap[l.v];
        const r = Math.max(0.002, (l.resistance || 0.05) * 0.95);
        const x = Math.max(0.012, (l.reactance || 0.08) * 1.15);
        const den = r * r + x * x;
        const g = r / den;
        const b = -x / den;
        const bSh = ((l.charging_kvar || 0) * 0.22) / (2 * Sbase);
        G[u][u] += g; G[v][v] += g; G[u][v] -= g; G[v][u] -= g;
        B[u][u] += b + bSh; B[v][v] += b + bSh; B[u][v] -= b; B[v][u] -= b;
      }

      const V = new Array(n).fill(vSlack);
      const th = new Array(n).fill(0);
      const nonSlack = [];
      for (let i = 0; i < n; i++) if (i !== slackIdx) nonSlack.push(i);
      const m = nonSlack.length;
      let maxMis = 999, worstIdx = 0, iters = 0;

      for (let it = 1; it <= 12; it++) {
        iters = it;
        const Pcalc = new Array(n).fill(0);
        const Qcalc = new Array(n).fill(0);
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            const ang = th[i] - th[j];
            const c = Math.cos(ang), s = Math.sin(ang);
            Pcalc[i] += V[i] * V[j] * (G[i][j] * c + B[i][j] * s);
            Qcalc[i] += V[i] * V[j] * (G[i][j] * s - B[i][j] * c);
          }
        }

        const mis = new Array(2 * m).fill(0);
        maxMis = 0; worstIdx = nonSlack[0] || 0;
        for (let a = 0; a < m; a++) {
          const i = nonSlack[a];
          const dP = Pspec[i] / Sbase - Pcalc[i];
          const dQ = Qspec[i] / Sbase - Qcalc[i];
          mis[a] = dP;
          mis[m + a] = dQ;
          const err = Math.max(Math.abs(dP), Math.abs(dQ));
          if (err > maxMis) { maxMis = err; worstIdx = i; }
        }
        if (maxMis < 1e-4) break;

        // 构造极坐标雅可比矩阵 J = [[H, N], [M, L]] (N, L 按 V_j 归一化求解 dV/V)
        const J = Array.from({ length: 2 * m }, () => new Array(2 * m).fill(0));
        for (let a = 0; a < m; a++) {
          const i = nonSlack[a];
          for (let b = 0; b < m; b++) {
            const j = nonSlack[b];
            if (i === j) {
              J[a][b] = -Qcalc[i] - B[i][i] * V[i] * V[i];
              J[a][m + b] = Pcalc[i] + G[i][i] * V[i] * V[i];
              J[m + a][b] = Pcalc[i] - G[i][i] * V[i] * V[i];
              J[m + a][m + b] = Qcalc[i] - B[i][i] * V[i] * V[i];
            } else {
              const ang = th[i] - th[j];
              const c = Math.cos(ang), s = Math.sin(ang);
              const vivj = V[i] * V[j];
              J[a][b] = vivj * (G[i][j] * s - B[i][j] * c);
              J[a][m + b] = vivj * (G[i][j] * c + B[i][j] * s);
              J[m + a][b] = -vivj * (G[i][j] * c + B[i][j] * s);
              J[m + a][m + b] = vivj * (G[i][j] * s - B[i][j] * c);
            }
          }
        }

        const dx = solveLinear(J, mis);
        let finite = true;
        for (let a = 0; a < m; a++) {
          const i = nonSlack[a];
          const dth = dx[a], dvr = dx[m + a];
          if (!Number.isFinite(dth) || !Number.isFinite(dvr)) { finite = false; break; }
          th[i] += clip(dth, -0.35, 0.35);
          V[i] = clip(V[i] * (1 + clip(dvr, -0.22, 0.22)), 0.35, 1.45);
        }
        if (!finite) { maxMis = 99; break; }
      }

      const minV = Math.min(...V);
      const maxV = Math.max(...V);
      const converged = Number.isFinite(maxMis) && maxMis < 2e-3 && minV >= 0.78 && maxV <= 1.25;
      return { converged, iters, maxMis, worstIdx, V, th, Sbase };
    }

    _computeDecoupledPF(comp, advanceClock) {
      const nCount = comp.length;
      const compSet = new Set(comp);
      const islandLines = Object.values(this.lines).filter((l) => !l.tripped && compSet.has(l.u) && compSet.has(l.v));
      if (nCount <= 1 || !islandLines.length) {
        comp.forEach((nid) => {
          const nd = this.nodes[nid];
          nd.voltage_pu = nd.powered ? 1.0 : 0.0;
          nd.voltage_status = nd.powered ? "OK" : "LOW";
        });
        islandLines.forEach((l) => { l.flow_kw = 0; l.q_flow_kvar = 0; l.loss_kw = 0; l.loss_pct = 0; l.loading_pct = 0; });
        return { lossKw: 0, uvlsShedKw: 0, converged: true, iters: 0, maxMis: 0, worstBus: "" };
      }

      const idxMap = {};
      comp.forEach((nid, i) => (idxMap[nid] = i));
      let slackIdx = 0;
      for (const pref of ["gt", "hydro", "pumped_hydro", "bess"]) {
        const fi = comp.findIndex((nid) => this.nodes[nid].btype === pref);
        if (fi >= 0) { slackIdx = fi; break; }
      }

      const autoAvc = this.app_mode === "game" && REALISM_TIERS[this.realism].auto_avc;
      const useFullNR = (this.app_mode === "pro") || (this.app_mode === "game" && this.realism === "hardcore");
      this.pf_solver = useFullNR ? "AC-NR" : "FDLF";

      const subs = comp.map((id) => this.nodes[id]).filter((n) => n.btype === "substation");
      const oltcBias = subs.length ? subs.reduce((a, s) => a + (s.oltc_tap - 1), 0) / subs.length : 0;
      const slackNode = this.nodes[comp[slackIdx]];
      let vSlack = 1.005 + slackNode.q_set_kvar / 2600 + oltcBias * 0.75;
      if (this.op_mode === "min_mode") vSlack += 0.020;
      else if (this.op_mode === "max_mode") vSlack -= 0.012;
      vSlack = clip(vSlack, 0.92, 1.09);

      const buildPQ = () => {
        const P = new Array(nCount).fill(0);
        const Q = new Array(nCount).fill(0);
        comp.forEach((nid, i) => {
          const nd = this.nodes[nid];
          P[i] = nd.output_kw;
          const cat = BUILDING_CATALOG[nd.btype].category;
          if (cat === "load") nd.q_kvar = roundN(-nd.q_demand_kvar, 1);
          else if (nd.btype === "capacitor") {
            const qm = nd.level >= 2 && BUILDING_CATALOG.capacitor.upgrade ? BUILDING_CATALOG.capacitor.upgrade.q_mult : 1.0;
            nd.q_kvar = roundN(nd.tap_steps * BUILDING_CATALOG.capacitor.step_kvar * qm, 1);
          } else if (nd.btype === "reactor") {
            const qm = nd.level >= 2 && BUILDING_CATALOG.reactor.upgrade ? BUILDING_CATALOG.reactor.upgrade.q_mult : 1.0;
            nd.q_kvar = roundN(nd.tap_steps * BUILDING_CATALOG.reactor.step_kvar * qm, 1);
          }
          else if (["gt", "hydro", "pumped_hydro", "bess"].includes(nd.btype)) nd.q_kvar = roundN(nd.q_set_kvar, 1);
          else nd.q_kvar = 0;
          Q[i] = nd.q_kvar;
        });
        return { P, Q };
      };

      const tripTicks = this.app_mode === "game" ? REALISM_TIERS[this.realism].trip_ticks : 5;
      let totalLossKw = 0;
      let uvlsShedKw = 0;
      let pfConverged = true;
      let pfIters = 1;
      let pfMaxMis = 0;
      let pfWorstBus = "";

      if (useFullNR) {
        // === 专业模式 & 全硬核专家：完整极坐标交流牛顿-拉夫逊法 + 真实调度中心 UVLS 低电压减载保护 ===
        let res = null;
        for (let uvlsStage = 0; uvlsStage <= 3; uvlsStage++) {
          const { P, Q } = buildPQ();
          res = this._runACNewtonRaphson(comp, islandLines, idxMap, slackIdx, P, Q, vSlack);
          pfIters = res.iters;
          pfMaxMis = roundN(res.maxMis, 5);
          pfWorstBus = this.nodes[comp[res.worstIdx]] ? this.nodes[comp[res.worstIdx]].label : "";
          if (res.converged) {
            pfConverged = true;
            break;
          }
          pfConverged = false;
          // 真实调度中心保护动作：AC 潮流发散/电压跌穿崩溃点 -> 触发 UVLS 自动切除低优先级负荷保主网！
          const loadNodes = comp
            .map((nid) => this.nodes[nid])
            .filter((nd) => BUILDING_CATALOG[nd.btype].category === "load" && nd.served_kw > 5)
            .sort((a, b) => BUILDING_CATALOG[a.btype].priority - BUILDING_CATALOG[b.btype].priority);
          if (!loadNodes.length || uvlsStage === 3) break;
          let stageCut = 0;
          loadNodes.forEach((ld, k) => {
            const frac = k === 0 ? 0.35 : 0.18;
            const cut = roundN(ld.served_kw * frac, 1);
            if (cut > 1) {
              const oldServed = Math.max(1, ld.served_kw);
              ld.shed_kw = roundN(ld.shed_kw + cut, 1);
              ld.served_kw = roundN(Math.max(0, ld.served_kw - cut), 1);
              ld.output_kw = -ld.served_kw;
              ld.q_demand_kvar = roundN(ld.q_demand_kvar * (ld.served_kw / oldServed), 1);
              ld.powered = ld.shed_kw <= (ld.demand_kw - ld.dr_kw) * 0.28 && ld.served_kw > 1;
              stageCut += cut;
            }
          });
          uvlsShedKw += stageCut;
          if (advanceClock && uvlsStage === 0 && stageCut > 1) {
            this._log("CRITICAL", `🚨 EMS 告警：AC 潮流发散（最大不平衡母线：${pfWorstBus}），触发 UVLS 低电压减载 ${stageCut.toFixed(0)}kW 保主网！`);
          }
        }

        // 回写各母线电压与支路复功率/真实 I²R 有功网损
        comp.forEach((nid, i) => {
          const nd = this.nodes[nid];
          if (!nd.powered && BUILDING_CATALOG[nd.btype].category === "load") {
            nd.voltage_pu = 0; nd.voltage_status = "LOW"; return;
          }
          const vVal = clip(res.V[i], 0.72, 1.18);
          nd.voltage_pu = roundN(vVal, 3);
          nd.voltage_status = vVal < 0.95 ? "LOW" : vVal > 1.05 ? "HIGH" : "OK";
        });

        const Sbase = res.Sbase;
        for (const l of islandLines) {
          const u = idxMap[l.u], v = idxMap[l.v];
          const Vu = res.V[u], Vv = res.V[v], dth = res.th[u] - res.th[v];
          const r = Math.max(0.002, (l.resistance || 0.05) * 0.95);
          const x = Math.max(0.012, (l.reactance || 0.08) * 1.15);
          const den = r * r + x * x;
          const g = r / den, b = -x / den;
          const bSh = ((l.charging_kvar || 0) * 0.22) / (2 * Sbase);
          const Puv = (Vu * Vu * g - Vu * Vv * (g * Math.cos(dth) + b * Math.sin(dth))) * Sbase;
          const Quv = (-Vu * Vu * (b + bSh) - Vu * Vv * (g * Math.sin(dth) - b * Math.cos(dth))) * Sbase;
          // 精确交流有功网损 P_loss = Re(S_uv + S_vu) = g * |V_u - V_v|^2 * Sbase >= 0
          const lossKw = Math.max(0, g * (Vu * Vu + Vv * Vv - 2 * Vu * Vv * Math.cos(dth)) * Sbase);
          l.flow_kw = roundN(Puv, 1);
          l.q_flow_kvar = roundN(Quv, 1);
          l.loss_kw = roundN(lossKw, 2);
          l.loss_pct = roundN(Math.abs(Puv) > 2 ? (lossKw / Math.abs(Puv)) * 100 : 0, 1);
          l.loading_pct = roundN((Math.hypot(Puv, Quv * 0.45) / Math.max(1, l.capacity_kw)) * 100, 1);
          totalLossKw += lossKw;

          if (advanceClock) {
            if (l.loading_pct > 108) {
              l.overload_ticks++;
              if (l.overload_ticks >= tripTicks) {
                l.tripped = true; l.flow_kw = 0; l.loss_kw = 0; l.loss_pct = 0; l.loading_pct = 0; this.trip_count++;
                this._log("CRITICAL", `🔥 线路 ${l.id} 持续严重过载 (>108%) 触发过流跳闸！`);
              }
            } else l.overload_ticks = Math.max(0, l.overload_ticks - 1);
          }
        }
      } else {
        // === 游戏模式（休闲保电 / 进阶调度）：永不发散快速解耦潮流 (FDLF) + 精确 I²R 线损模型 ===
        const B = Array.from({ length: nCount }, () => new Array(nCount).fill(0));
        const { P, Q } = buildPQ();
        P[slackIdx] -= P.reduce((a, b) => a + b, 0);

        for (const l of islandLines) {
          const iu = idxMap[l.u], iv = idxMap[l.v];
          const bVal = 1 / Math.max(0.015, l.reactance);
          B[iu][iu] += bVal; B[iv][iv] += bVal; B[iu][iv] -= bVal; B[iv][iu] -= bVal;
        }

        const keep = [];
        for (let i = 0; i < nCount; i++) if (i !== slackIdx) keep.push(i);
        const thetaRed = solveLinear(keep.map((r) => keep.map((c) => B[r][c])), keep.map((r) => P[r]));
        const theta = new Array(nCount).fill(0);
        keep.forEach((idx, k) => (theta[idx] = thetaRed[k]));

        for (const l of islandLines) {
          const iu = idxMap[l.u], iv = idxMap[l.v];
          const flow = (theta[iu] - theta[iv]) / Math.max(0.015, l.reactance);
          l.flow_kw = roundN(flow, 1);
          l.loading_pct = roundN((Math.abs(flow) / Math.max(1, l.capacity_kw)) * 100, 1);

          const qChHalf = 0.5 * l.charging_kvar;
          const qLoss = Math.pow(Math.abs(flow) / 420, 2) * l.reactance * 760;
          Q[iu] += qChHalf - 0.5 * qLoss;
          Q[iv] += qChHalf - 0.5 * qLoss;

          if (advanceClock) {
            if (l.loading_pct > 108) {
              l.overload_ticks++;
              if (l.overload_ticks >= tripTicks) {
                l.tripped = true; l.flow_kw = 0; l.loss_kw = 0; l.loss_pct = 0; l.loading_pct = 0; this.trip_count++;
                this._log("CRITICAL", `🔥 线路 ${l.id} 持续严重过载 (>108%) 触发过流跳闸！`);
              }
            } else l.overload_ticks = Math.max(0, l.overload_ticks - 1);
          }
        }

        const dvRed = solveLinear(keep.map((r) => keep.map((c) => B[r][c] + (r === c ? 0.35 : 0))), keep.map((r) => Q[r] / 3800));
        const dv = new Array(nCount).fill(0);
        keep.forEach((idx, k) => (dv[idx] = dvRed[k]));

        comp.forEach((nid, i) => {
          const nd = this.nodes[nid];
          if (!nd.powered && BUILDING_CATALOG[nd.btype].category === "load") {
            nd.voltage_pu = 0; nd.voltage_status = "LOW"; return;
          }
          let vVal = vSlack + dv[i] + (BUILDING_CATALOG[nd.btype].category === "load" ? oltcBias * 0.45 : 0);
          if (autoAvc) vVal = clip(1.0 + (vVal - 1.0) * 0.38, 0.96, 1.04);
          vVal = clip(vVal, 0.82, 1.15);
          nd.voltage_pu = roundN(vVal, 3);
          nd.voltage_status = vVal < 0.95 ? "LOW" : vVal > 1.05 ? "HIGH" : "OK";
        });

        islandLines.forEach((l) => {
          if (l.tripped) return;
          const vu = this.nodes[l.u].voltage_pu || 1.0;
          const vv = this.nodes[l.v].voltage_pu || 1.0;
          const vAvg = Math.max(0.75, 0.5 * (vu + vv));
          const qFlow = ((vu - vv) / Math.max(0.02, l.reactance)) * 800;
          l.q_flow_kvar = roundN(qFlow, 1);
          // 真实 I²R 支路有功网损：P_loss = (P² + Q²) / V² * R_pu * S_base
          const s2Pu = (l.flow_kw * l.flow_kw + qFlow * qFlow) / (1000 * 1000);
          const lossKw = Math.max(0, (s2Pu / (vAvg * vAvg)) * (l.resistance || 0.08) * 1000);
          l.loss_kw = roundN(lossKw, 2);
          l.loss_pct = roundN(Math.abs(l.flow_kw) > 2 ? (lossKw / Math.abs(l.flow_kw)) * 100 : 0, 1);
          totalLossKw += lossKw;
        });
      }

      return { lossKw: totalLossKw, uvlsShedKw, converged: pfConverged, iters: pfIters, maxMis: pfMaxMis, worstBus: pfWorstBus };
    }

    _solveCurrentSnapshot(advanceClock = true) {
      const dtH = 5 / 60;
      this._updateWeatherAndClouds(advanceClock);
      const hr = (this.step_idx * 5) / 60;
      const sea = SEASONS[this.season];
      const diff = DIFFICULTIES[this.difficulty] || DIFFICULTIES.normal;

      // 游戏模式下负荷随天数温和增长
      const dayLoadMult =
        this.app_mode === "game"
          ? (this.day <= DAY_PROFILES.length ? DAY_PROFILES[this.day - 1].load_mult : 1.26 + (this.day - 7) * 0.03) * diff.load_growth_mult
          : 1.0;

      const modeLoadMult = this.op_mode === "max_mode" ? 1.32 : this.op_mode === "min_mode" ? 0.34 : 1.0;
      const effPf = this.op_mode === "max_mode" ? Math.max(0.78, sea.load_pf - 0.04) : this.op_mode === "min_mode" ? Math.min(0.97, sea.load_pf + 0.04) : sea.load_pf;
      const tanPhi = Math.tan(Math.acos(effPf));

      for (const node of Object.values(this.nodes)) {
        const tile = this.tiles[node.y][node.x];
        const meta = BUILDING_CATALOG[node.btype];
        const lvMult = (node.level === 2 && meta.upgrade && meta.upgrade.power_mult) ? meta.upgrade.power_mult : 1.0;

        let shade = 0;
        for (const c of this.clouds) {
          const d = Math.hypot(node.x + 0.5 - c.x, node.y + 0.5 - c.y);
          if (d < c.radius) shade = Math.max(shade, c.density * (1 - (d / c.radius) ** 2));
        }
        node.cloud_shade = roundN(Math.min(0.92, shade), 3);

        if (node.btype === "pv") {
          const lt = this.temperature_c - (tile.elevation_m / 100) * 0.65;
          const tCell = lt + 26 * this.solar_clear_factor * (1 - node.cloud_shade);
          const tempCoeff = node.level === 2 ? 0.0022 : 0.0045; // Lv.2 双面高效组件抗高温衰减减半！
          const td = Math.max(0.75, 1 - tempCoeff * Math.max(0, tCell - 25));
          node.avail_kw = roundN(meta.rated_kw * lvMult * this.solar_clear_factor * (1 - 0.9 * node.cloud_shade) * td * tile.solar_mult, 1);
        } else if (node.btype === "wind") {
          const vl = this.wind_speed_ms * tile.wind_mult;
          const vCutIn = node.level === 2 ? 2.5 : 3.0; // Lv.2 大叶轮低风速启动！
          const wr = vl < vCutIn ? 0 : vl >= 12.5 ? 1 : Math.pow((vl - vCutIn) / (12.5 - vCutIn), 3);
          node.avail_kw = roundN(meta.rated_kw * lvMult * clip(tile.wind_mult, 0.85, 1.35) * wr, 1);
        } else if (node.btype === "hydro") {
          const capMult = node.level === 2 ? 1.25 : 1.0;
          const ratedSite = meta.rated_kw * lvMult * tile.hydro_mult;
          node.inflow_kw = roundN(ratedSite * this.inflow_ratio_now, 1);
          const resCap = meta.reservoir_kwh * capMult * Math.max(0.6, tile.hydro_mult);
          node.avail_kw = roundN(Math.min(ratedSite, node.inflow_kw + (Math.max(0, node.soc - 0.1) * resCap) / dtH), 1);
        } else if (node.btype === "pumped_hydro") {
          node.avail_kw = roundN(meta.rated_kw * lvMult * clip(tile.hydro_mult, 0.85, 1.35), 1);
        } else if (node.btype === "gt" || node.btype === "bess") {
          node.avail_kw = roundN(meta.rated_kw * lvMult, 1);
        } else if (meta.category === "load") {
          const base = meta.base_kw * sea.load_mult;
          const diurnal =
            this.op_mode === "max_mode" ? 1.15 :
            this.op_mode === "min_mode" ? 0.72 :
            (0.72 + 0.25 * Math.exp(-0.5 * ((hr - 13) / 3.2) ** 2) + 0.36 * Math.exp(-0.5 * ((hr - 19.8) / 2.6) ** 2) - 0.16 * Math.exp(-0.5 * ((hr - 4) / 2.2) ** 2));
          const thHot = Math.max(0, this.temperature_c - 27.5);
          const thCold = Math.max(0, 10 - this.temperature_c);
          const acM = node.btype === "residential" ? 1.25 : node.btype === "commercial" ? 0.95 : 0.35;
          const thermKw = (6.8 * thHot + 0.45 * Math.max(0, this.temperature_c - 34) ** 2 + 4.5 * thCold) * acM;
          const pDem = Math.max(25, (base * diurnal + thermKw) * modeLoadMult * dayLoadMult);
          node.demand_kw = roundN(pDem, 1);
          const extraQ = (this.season === "summer" && this.temperature_c > 35) ? 0.12 : 0;
          node.q_demand_kvar = roundN(pDem * (tanPhi + extraQ), 1);
        }
      }

      const islands = this._findIslands();
      let sysImb = 0, sysShed = 0, sysSpill = 0, sysInert = 0, fastHydroReg = 0, sysBessOn = 0;
      let stepRevYuan = 0, stepFuelOmYuan = 0, stepPenaltyYuan = 0, stepGreenKwh = 0, stepServedKwh = 0;

      Object.values(this.lines).forEach((l) => {
        if (l.tripped) { l.flow_kw = 0; l.q_flow_kvar = 0; l.loading_pct = 0; }
      });

      const _stParams = (n) => {
        const meta = BUILDING_CATALOG[n.btype];
        const cMult = (n.level === 2 && meta.upgrade && meta.upgrade.cap_mult) ? meta.upgrade.cap_mult : 1.0;
        const cap = meta.capacity_kwh * cMult;
        const ec = n.btype === "pumped_hydro" ? (n.level === 2 ? 0.90 : 0.86) : 0.94;
        const ed = n.btype === "pumped_hydro" ? (n.level === 2 ? 0.91 : 0.88) : 0.94;
        return { cap, ec, ed };
      };

      let sysLossKw = 0, sysUvlsKw = 0, sysConv = true, sysIters = 0, sysMaxMis = 0, sysWorstBus = "";
      islands.forEach((comp, idx) => {
        const nodesIn = comp.map((id) => this.nodes[id]);
        nodesIn.forEach((n) => { n.island_id = idx; n.output_kw = 0; n.spillage_kw = 0; n.shed_kw = 0; n.dr_kw = 0; });

        const loads = nodesIn.filter((n) => BUILDING_CATALOG[n.btype].category === "load");
        const pvsWinds = nodesIn.filter((n) => n.btype === "pv" || n.btype === "wind");
        const hydros = nodesIn.filter((n) => n.btype === "hydro");
        const pumpeds = nodesIn.filter((n) => n.btype === "pumped_hydro");
        const gts = nodesIn.filter((n) => n.btype === "gt");
        const besses = nodesIn.filter((n) => n.btype === "bess");
        const islandDemand = loads.reduce((a, n) => a + n.demand_kw, 0);

        pvsWinds.forEach((n) => (n.output_kw = n.avail_kw));
        const peakingHydros = [], peakingGts = [], peakingStorages = [];

        hydros.forEach((n) => {
          if (n.unit_role === "manual" || n.manual_p) n.output_kw = roundN(clip(n.p_set_kw, 0, n.avail_kw), 1);
          else if (n.unit_role === "baseload") {
            const tb = this.effective_hydro_regime === "wet" ? n.avail_kw : Math.min(n.avail_kw, Math.max(n.inflow_kw, n.avail_kw * 0.82));
            n.output_kw = roundN(tb, 1);
          } else peakingHydros.push(n);
        });

        gts.forEach((n) => {
          const gtRamp = n.level === 2 ? 46 : 38;
          const fuelRate = n.level === 2 ? 0.58 : 0.68; // Lv.2 联合循环降气耗 -15%！
          const lo = advanceClock ? Math.max(0, n.gt_prev_kw - gtRamp) : 0;
          const hi = advanceClock ? Math.min(n.avail_kw, n.gt_prev_kw + gtRamp) : n.avail_kw;
          if (n.unit_role === "manual" || n.manual_p) {
            n.output_kw = roundN(clip(n.p_set_kw, lo, hi), 1);
            if (advanceClock) n.gt_prev_kw = n.output_kw;
            sysInert += n.output_kw; stepFuelOmYuan += n.output_kw * dtH * fuelRate;
          } else if (n.unit_role === "baseload") {
            const br = this.op_mode === "min_mode" ? 0.35 : this.op_mode === "max_mode" ? 0.85 : 0.72;
            n.output_kw = roundN(clip(n.avail_kw * br, lo, hi), 1);
            if (advanceClock) n.gt_prev_kw = n.output_kw;
            sysInert += n.output_kw; stepFuelOmYuan += n.output_kw * dtH * fuelRate;
          } else peakingGts.push(n);
        });

        [...pumpeds, ...besses].forEach((n) => {
          const { cap, ec, ed } = _stParams(n);
          if (n.unit_role === "manual" || n.manual_p) {
            const md = Math.min(n.avail_kw, (Math.max(0, n.soc - 0.1) * cap * ed) / dtH);
            const mc = Math.min(n.avail_kw, (Math.max(0, 0.95 - n.soc) * cap) / (ec * dtH));
            const pi = clip(n.p_set_kw, -mc, md);
            n.output_kw = roundN(pi, 1);
            if (advanceClock) n.soc = roundN(pi >= 0 ? Math.max(0.1, n.soc - (pi * dtH) / (cap * ed)) : Math.min(0.95, n.soc + (-pi * dtH * ec) / cap), 4);
            if (n.btype === "pumped_hydro") sysInert += Math.abs(pi) * 0.8 + 80;
            else if (n.soc > 0.12) sysBessOn++;
            stepFuelOmYuan += Math.abs(pi) * dtH * (n.btype === "pumped_hydro" ? 0.1 : 0.16);
          } else peakingStorages.push(n);
        });

        const fixedSup =
          pvsWinds.reduce((a, n) => a + n.output_kw, 0) +
          hydros.filter((n) => !peakingHydros.includes(n)).reduce((a, n) => a + n.output_kw, 0) +
          gts.filter((n) => !peakingGts.includes(n)).reduce((a, n) => a + n.output_kw, 0) +
          [...pumpeds, ...besses].filter((n) => !peakingStorages.includes(n)).reduce((a, n) => a + n.output_kw, 0);

        let net = islandDemand - fixedSup;

        if (peakingHydros.length) {
          if (net > 0) {
            const totA = peakingHydros.reduce((a, n) => a + n.avail_kw, 0);
            const take = Math.min(net, totA);
            peakingHydros.forEach((n) => {
              n.output_kw = roundN(take * (n.avail_kw / Math.max(1e-6, totA)), 1);
              if (n.soc > 0.14) fastHydroReg += n.avail_kw;
            });
            net -= take;
          } else {
            peakingHydros.forEach((n) => { n.output_kw = 0; if (n.soc > 0.14) fastHydroReg += n.avail_kw * 0.8; });
          }
        }

        const gtMinSum = peakingGts.reduce((a, n) => a + Math.max(0, n.gt_prev_kw - (n.level === 2 ? 46 : 38)), 0);
        const gtMaxSum = peakingGts.reduce((a, n) => a + Math.min(n.avail_kw, n.gt_prev_kw + (n.level === 2 ? 46 : 38)), 0);
        const stCaps = (n) => {
          const { cap, ec, ed } = _stParams(n);
          return [Math.min(n.avail_kw, (Math.max(0, n.soc - 0.1) * cap * ed) / dtH), Math.min(n.avail_kw, (Math.max(0, 0.95 - n.soc) * cap) / (ec * dtH))];
        };
        const stDisSum = peakingStorages.reduce((a, n) => a + stCaps(n)[0], 0);
        const stChSum = peakingStorages.reduce((a, n) => a + stCaps(n)[1], 0);

        let mpcPre = 0, mpcFloor = gtMinSum;
        if (this.controller_mode === "mpc" && this.op_mode !== "min_mode") {
          if (hr >= 10 && hr <= 16.5 && peakingStorages.length) {
            const avgS = peakingStorages.reduce((a, n) => a + n.soc, 0) / peakingStorages.length;
            if (avgS < 0.86) mpcPre = Math.min(stChSum * 0.6, 100 * peakingStorages.length);
          }
          if (hr >= 15.5 && hr <= 20.5 && peakingGts.length) {
            mpcFloor = Math.min(gtMaxSum, Math.max(gtMinSum, 0.62 * peakingGts.reduce((a, n) => a + n.avail_kw, 0)));
          }
        }

        let gtDisp = 0, stDisp = 0, drDisp = 0;
        if (net <= 0) {
          gtDisp = (this.controller_mode === "mpc" && this.op_mode !== "min_mode") ? mpcFloor : gtMinSum;
          const surp = -net + gtDisp;
          stDisp = -Math.min(stChSum, surp);
          const curt = Math.max(0, surp + stDisp);
          const pvwSum = pvsWinds.reduce((a, n) => a + n.output_kw, 0);
          if (curt > 0.1 && pvwSum > 0.1) {
            const kr = Math.max(0, (pvwSum - curt) / pvwSum);
            pvsWinds.forEach((n) => (n.output_kw = roundN(n.output_kw * kr, 1)));
          }
        } else {
          if (this.controller_mode === "mpc") {
            gtDisp = clip(Math.max(mpcFloor, net + mpcPre), gtMinSum, gtMaxSum);
            const rem = net - gtDisp;
            stDisp = rem > 0 ? Math.min(stDisSum, rem) : -Math.min(stChSum, -rem);
          } else {
            const stW = Math.min(stDisSum, net * 0.55);
            gtDisp = clip(net - stW, gtMinSum, gtMaxSum);
            stDisp = clip(net - gtDisp, -stChSum, stDisSum);
          }
          const sf = net - gtDisp - stDisp;
          const drAv = loads.reduce((a, n) => a + (n.btype === "residential" ? n.demand_kw * 0.22 : n.btype === "commercial" ? n.demand_kw * 0.12 : 0), 0);
          drDisp = sf > 5 ? Math.min(drAv, sf) : 0;
        }

        peakingGts.forEach((n) => {
          const rmp = n.level === 2 ? 46 : 38;
          const fuelRate = n.level === 2 ? 0.58 : 0.68;
          const lo = Math.max(0, n.gt_prev_kw - rmp);
          const hi = Math.min(n.avail_kw, n.gt_prev_kw + rmp);
          const sh = gtMaxSum > gtMinSum ? (hi - lo) / (gtMaxSum - gtMinSum) : 1 / peakingGts.length;
          n.output_kw = roundN(lo + sh * (gtDisp - gtMinSum), 1);
          if (advanceClock) n.gt_prev_kw = n.output_kw;
          sysInert += n.output_kw; stepFuelOmYuan += n.output_kw * dtH * fuelRate;
        });

        peakingStorages.forEach((n) => {
          const [md, mc] = stCaps(n);
          const { cap, ec, ed } = _stParams(n);
          const pi = stDisp >= 0 ? (stDisSum > 1e-6 ? stDisp * (md / stDisSum) : 0) : (stChSum > 1e-6 ? stDisp * (mc / stChSum) : 0);
          if (advanceClock) {
            n.soc = roundN(stDisp >= 0 ? Math.max(0.1, n.soc - (pi * dtH) / (cap * ed)) : Math.min(0.95, n.soc + (-pi * dtH * ec) / cap), 4);
          }
          n.output_kw = roundN(pi, 1);
          if (n.btype === "pumped_hydro") { sysInert += Math.abs(pi) * 0.8 + 90; if (n.soc > 0.14) fastHydroReg += n.avail_kw * 0.9; }
          else if (n.soc > 0.12) sysBessOn++;
          stepFuelOmYuan += Math.abs(pi) * dtH * (n.btype === "pumped_hydro" ? 0.1 : 0.16);
        });

        hydros.forEach((n) => {
          const tile = this.tiles[n.y][n.x];
          const cMult = n.level === 2 ? 1.25 : 1.0;
          const resCap = BUILDING_CATALOG.hydro.reservoir_kwh * cMult * Math.max(0.6, tile.hydro_mult);
          sysInert += n.output_kw * 0.8 + 40;
          if (advanceClock) {
            let newKwh = n.soc * resCap + (n.inflow_kw - n.output_kw) * dtH;
            if (newKwh > resCap) {
              const sk = newKwh - resCap; n.spillage_kw = roundN(sk / dtH, 1); sysSpill += sk; newKwh = resCap;
            } else n.spillage_kw = 0;
            n.soc = roundN(clip(newKwh / resCap, 0.1, 1.0), 4);
          } else if (n.soc >= 0.99 && n.inflow_kw > n.output_kw + 5) {
            n.spillage_kw = roundN(n.inflow_kw - n.output_kw, 1);
          }
        });

        stepGreenKwh += [...pvsWinds, ...hydros].reduce((a, n) => a + Math.max(0, n.output_kw) * dtH, 0);

        const totSup = [...pvsWinds, ...hydros, ...gts, ...pumpeds, ...besses].reduce((a, n) => a + n.output_kw, 0);
        let remDr = drDisp;
        loads.forEach((n) => {
          if ((n.btype === "residential" || n.btype === "commercial") && remDr > 0.1) {
            const take = Math.min(n.demand_kw * (n.btype === "residential" ? 0.22 : 0.12), remDr);
            n.dr_kw = roundN(take, 1); remDr -= take; stepFuelOmYuan += take * dtH * 0.95;
          }
        });

        const effDem = loads.reduce((a, n) => a + (n.demand_kw - n.dr_kw), 0);
        let remDef = Math.max(0, effDem - totSup);
        sysImb += totSup - effDem;

        [...loads].sort((a, b) => BUILDING_CATALOG[a.btype].priority - BUILDING_CATALOG[b.btype].priority).forEach((n) => {
          const need = n.demand_kw - n.dr_kw;
          if (remDef > 0.5) {
            const cut = Math.min(need, remDef); n.shed_kw = roundN(cut, 1); remDef -= cut;
          } else n.shed_kw = 0;
          n.served_kw = roundN(Math.max(0, need - n.shed_kw), 1);
          n.output_kw = -n.served_kw;
          n.powered = n.shed_kw <= need * 0.25 && n.served_kw > 1;
          if (advanceClock && !n.powered && n.btype === "hospital") {
            this._log("CRITICAL", `🚨 一级负荷「${n.label}」失电停电！高额违约金扣款中！`);
          }
          // 分时售电收入 & 停电违约金（开局接通 M1 阶段前 2 小时免收黑灯初始罚金，避免新手刚上手被错罚）
          stepServedKwh += n.served_kw * dtH;
          stepRevYuan += n.served_kw * dtH * this.tou_price_now;
          const isInitialGrace = this.app_mode === "game" && this.mission_idx === 0 && this.day === 1 && hr < 3.0;
          if (!isInitialGrace) {
            sysShed += n.shed_kw;
            const penRate = (n.btype === "hospital" ? 18.0 : 7.5) * diff.penalty_mult;
            stepPenaltyYuan += n.shed_kw * dtH * penRate;
          }
        });

        const pfRes = this._computeDecoupledPF(comp, advanceClock);
        sysLossKw += pfRes.lossKw;
        sysUvlsKw += pfRes.uvlsShedKw;
        if (!pfRes.converged) sysConv = false;
        if (pfRes.iters > sysIters) sysIters = pfRes.iters;
        if (pfRes.maxMis >= sysMaxMis) { sysMaxMis = pfRes.maxMis; if (pfRes.worstBus) sysWorstBus = pfRes.worstBus; }
        if (pfRes.uvlsShedKw > 0.5) {
          sysShed += pfRes.uvlsShedKw;
          stepPenaltyYuan += pfRes.uvlsShedKw * dtH * 8.5 * diff.penalty_mult;
        }
      });

      this.total_loss_kw = roundN(sysLossKw, 1);
      const totServedNow = Object.values(this.nodes).filter((n) => BUILDING_CATALOG[n.btype].category === "load").reduce((a, n) => a + n.served_kw, 0);
      this.loss_rate_pct = roundN(totServedNow + sysLossKw > 1 ? (sysLossKw / (totServedNow + sysLossKw)) * 100 : 0, 1);
      this.ac_converged = sysConv;
      this.ac_iters = sysIters;
      this.ac_max_mismatch = sysMaxMis;
      this.ac_worst_bus = sysWorstBus;
      this.uvls_shed_kw = roundN(sysUvlsKw, 1);

      // 输电线损折合购电/发电损失成本（按现实约 72% 分时电价价值计入电网经营损失）
      const stepLossKwh = sysLossKw * dtH;
      const stepLossYuan = stepLossKwh * this.tou_price_now * 0.72;

      const inScale = this.op_mode === "min_mode" ? 0.72 : this.op_mode === "max_mode" ? 1.15 : 1.0;
      const hEff = (1.3 + Math.min(3.2, sysInert / 260) + Math.min(1.1, sysBessOn * 0.55)) * inScale;
      this.h_eff_s = roundN(hEff, 2);

      const hDamp = 1 / (1 + Math.min(1.2, fastHydroReg / 280));
      const jit = (Math.sin(this.step_idx * 2.1) * 9 + Math.cos(this.step_idx * 4.7) * 5.5) * hDamp;
      const df = (((sysImb * (0.75 + 0.25 * hDamp) + jit) / 1000) * 2.4) / Math.max(1.1, hEff * 0.55);
      this.frequency_hz = roundN(clip(50 + df, 48.8, 51.2), 3);

      const pvs = Object.values(this.nodes).filter((n) => n.voltage_pu > 0.5).map((n) => n.voltage_pu);
      this.v_min_pu = pvs.length ? roundN(Math.min(...pvs), 3) : 0;
      this.v_max_pu = pvs.length ? roundN(Math.max(...pvs), 3) : 0;

      // 全硬核模式下，严重母线电压越限也计入电能质量违约金
      const voltBad = Object.values(this.nodes).filter((n) => n.voltage_status !== "OK").length;
      if (this.app_mode === "game" && REALISM_TIERS[this.realism].strict_volt_fine && voltBad > 0) {
        stepPenaltyYuan += voltBad * 12.0 * dtH * diff.penalty_mult;
      }

      // 固定资产日运维摊销 (万元 -> 元)
      const omStepWan = Object.values(this.nodes).reduce((a, n) => a + (BUILDING_CATALOG[n.btype].om_wan_day || 0) / 288, 0);
      const revWan = (stepRevYuan * GAME_CASH_SCALE) / 10000;
      const fuelOmWan = (stepFuelOmYuan * GAME_CASH_SCALE) / 10000 + omStepWan;
      const lossWan = (stepLossYuan * GAME_CASH_SCALE) / 10000;
      const penWan = (stepPenaltyYuan * GAME_CASH_SCALE) / 10000;
      const netStepWan = revWan - fuelOmWan - lossWan - penWan;
      this.cashflow_per_hr = roundN(netStepWan / dtH, 1);

      if (advanceClock) {
        this.max_freq_dev_hz = roundN(Math.max(this.max_freq_dev_hz, Math.abs(this.frequency_hz - 50)), 3);
        this.total_cost_yuan = roundN(this.total_cost_yuan + stepFuelOmYuan + stepLossYuan + stepPenaltyYuan, 1);
        this.total_shed_kwh = roundN(this.total_shed_kwh + sysShed * dtH, 1);
        this.total_spillage_kwh = roundN(this.total_spillage_kwh + sysSpill, 1);

        if (this.app_mode === "game") {
          this.cash_wan = roundN(this.cash_wan + netStepWan, 2);
          this.day_revenue_wan = roundN(this.day_revenue_wan + revWan, 2);
          this.day_fuel_om_wan = roundN(this.day_fuel_om_wan + fuelOmWan, 2);
          this.day_loss_wan = roundN(this.day_loss_wan + lossWan, 2);
          this.day_loss_kwh = roundN(this.day_loss_kwh + stepLossKwh, 1);
          this.day_penalty_wan = roundN(this.day_penalty_wan + penWan, 2);
          this.day_shed_kwh = roundN(this.day_shed_kwh + sysShed * dtH, 1);
          this.day_green_kwh += stepGreenKwh;
          this.day_total_kwh += stepServedKwh;
          this.total_profit_wan = roundN(this.total_profit_wan + netStepWan, 1);

          if (this.cash_wan < -80) {
            this.game_over = {
              reason: "bankrupt",
              day: this.day,
              cash_wan: this.cash_wan,
              total_shed_kwh: this.total_shed_kwh,
              msg: "持续停电违约或资金链断裂导致电网公司严重资不抵债（负债超 ¥80万）！",
            };
          }
        }

        const hh = String(Math.floor(hr) % 24).padStart(2, "0");
        const mm = String(Math.round((hr - Math.floor(hr)) * 60) % 60).padStart(2, "0");
        this.freq_history.push({ step: this.step_idx, time: `${hh}:${mm}`, freq: this.frequency_hz });
        if (this.freq_history.length > 288) this.freq_history.shift();
        this.step_idx++;

        // 游戏模式：满 24 小时 (step 288) 自动生成每日经营结算报告！
        if (this.app_mode === "game" && !this.game_over && this.step_idx >= this.total_steps) {
          const dayNet = roundN(this.day_revenue_wan - this.day_fuel_om_wan - this.day_loss_wan - this.day_penalty_wan, 1);
          const greenPct = this.day_total_kwh > 1 ? roundN(Math.min(100, (this.day_green_kwh / this.day_total_kwh) * 100), 1) : 100;
          const dayLossPct = this.day_total_kwh + this.day_loss_kwh > 1 ? roundN((this.day_loss_kwh / (this.day_total_kwh + this.day_loss_kwh)) * 100, 1) : 0;
          const isFinal = !this.endless_mode && this.day >= this.target_days;
          this.pending_day_report = {
            day: this.day,
            is_final_victory: isFinal,
            revenue_wan: roundN(this.day_revenue_wan, 1),
            fuel_om_wan: roundN(this.day_fuel_om_wan, 1),
            loss_wan: roundN(this.day_loss_wan, 1),
            loss_kwh: roundN(this.day_loss_kwh, 1),
            loss_rate_pct: dayLossPct,
            penalty_wan: roundN(this.day_penalty_wan, 1),
            net_profit_wan: dayNet,
            cash_wan: roundN(this.cash_wan, 1),
            shed_kwh: roundN(this.day_shed_kwh, 1),
            green_pct: greenPct,
            next_brief: this.day < DAY_PROFILES.length ? `${DAY_PROFILES[this.day].title}：${DAY_PROFILES[this.day].brief}` : "下一日进入无尽四季轮转经营挑战！",
          };
          if (isFinal) {
            this.game_over = {
              reason: "victory",
              day: this.day,
              cash_wan: roundN(this.cash_wan, 1),
              total_profit_wan: this.total_profit_wan,
              total_shed_kwh: this.total_shed_kwh,
              msg: `恭喜扛过 7 天超强厄尔尼诺极端大考！期末现金 ¥${roundN(this.cash_wan, 1)}万，可继续挑战无尽模式！`,
            };
          }
        }
      }
    }

    advance(nSteps = 1) {
      const n = clip(Math.round(nSteps), 1, 12);
      for (let i = 0; i < n; i++) {
        if (this.pending_day_report || this.game_over) break;
        if (this.step_idx >= this.total_steps) break;
        this._solveCurrentSnapshot(true);
      }
      return this.getState();
    }

    getState() {
      const hr = (this.step_idx * 5) / 60;
      const hh = String(Math.floor(hr) % 24).padStart(2, "0");
      const mm = String(Math.round((hr - Math.floor(hr)) * 60) % 60).padStart(2, "0");
      const nodeList = Object.values(this.nodes);
      const lineList = Object.values(this.lines);
      const loads = nodeList.filter((n) => BUILDING_CATALOG[n.btype].category === "load");
      const blackoutZones = loads.filter((n) => !n.powered).length;
      const trippedLines = lineList.filter((l) => l.tripped).length;
      const overloadedLines = lineList.filter((l) => !l.tripped && l.loading_pct >= 85).length;
      const lowV = nodeList.filter((n) => n.voltage_status === "LOW").length;
      const highV = nodeList.filter((n) => n.voltage_status === "HIGH").length;

      let status = "NORMAL";
      if (blackoutZones > 0 || trippedLines > 0 || Math.abs(this.frequency_hz - 50) >= 0.45) status = "CRITICAL";
      else if (overloadedLines > 0 || lowV > 0 || highV > 0 || Math.abs(this.frequency_hz - 50) >= 0.2) status = "WARNING";

      return {
        app_mode: this.app_mode,
        cols: this.cols,
        rows: this.rows,
        map_size_id: this.map_size_id,
        area_km2: roundN(this.cols * this.rows * TILE_AREA_KM2, 1),
        map_sizes: Object.values(MAP_SIZES),
        city_scales: Object.values(CITY_SCALES),
        difficulties: Object.values(DIFFICULTIES),
        realism_tiers: Object.values(REALISM_TIERS),
        terrain_preset: this.terrain_preset,
        terrain_seed: this.terrain_seed,
        terrain_presets: Object.values(TERRAIN_PRESETS),
        seasons: Object.values(SEASONS),
        hydro_regimes: Object.values(HYDRO_REGIMES),
        op_modes: Object.values(OP_MODES),
        vertex_elev: this.vertex_elev,
        tiles: this.tiles,
        river_path: this.river_path,
        catalog: BUILDING_CATALOG,
        nodes: nodeList.map((n) => {
          const meta = BUILDING_CATALOG[n.btype];
          const needsExp = n.level < 2 && meta && meta.upgrade && meta.upgrade.expand_on_upgrade;
          return {
            ...n,
            extra_tiles: (n.extra_tiles || []).map((t) => ({ ...t })),
            upgrade_expand_tile: needsExp ? this._findBestExpansionTile(n.btype, n.x, n.y, n.id) : null,
          };
        }),
        lines: lineList.map((l) => ({
          ...l,
          stepup35_check: l.voltage_kv === 35 ? { ok: false, reason: "已是 35kV 主干线", cost_wan: 0 } : this._check35kVEligibility(l),
        })),
        clouds: this.clouds.map((c) => ({ ...c })),
        game: {
          day: this.day,
          target_days: this.target_days,
          endless_mode: this.endless_mode,
          day_title: this.day <= DAY_PROFILES.length ? DAY_PROFILES[this.day - 1].title : `Day ${this.day} · 无尽经营`,
          day_brief: this.day <= DAY_PROFILES.length ? DAY_PROFILES[this.day - 1].brief : "四季轮转无尽电网经营挑战",
          city_scale: this.city_scale,
          difficulty: this.difficulty,
          realism: this.realism,
          cash_wan: roundN(this.cash_wan, 1),
          cashflow_per_hr: this.cashflow_per_hr,
          tou_price: this.tou_price_now,
          day_revenue_wan: roundN(this.day_revenue_wan, 1),
          day_fuel_om_wan: roundN(this.day_fuel_om_wan, 1),
          day_loss_wan: roundN(this.day_loss_wan, 1),
          day_loss_kwh: roundN(this.day_loss_kwh, 1),
          day_penalty_wan: roundN(this.day_penalty_wan, 1),
          total_profit_wan: roundN(this.total_profit_wan, 1),
          unlocks: this._getUnlockMeta(),
          mission: this._getMissionProgress(),
          last_game_event: this.last_game_event,
          pending_day_report: this.pending_day_report,
          game_over: this.game_over,
        },
        sim: {
          step: this.step_idx,
          total_steps: this.total_steps,
          time_str: `${hh}:${mm}`,
          done: this.step_idx >= this.total_steps,
          season: this.season,
          hydro_regime: this.hydro_regime,
          effective_hydro_regime: this.effective_hydro_regime,
          op_mode: this.op_mode,
          oni: this.oni,
          controller_mode: this.controller_mode,
          pf_solver: this.pf_solver,
          ac_converged: this.ac_converged,
          ac_iters: this.ac_iters,
          ac_max_mismatch: this.ac_max_mismatch,
          ac_worst_bus: this.ac_worst_bus,
          uvls_shed_kw: this.uvls_shed_kw,
          total_loss_kw: this.total_loss_kw,
          loss_rate_pct: this.loss_rate_pct,
          frequency_hz: this.frequency_hz,
          h_eff_s: this.h_eff_s,
          v_min_pu: this.v_min_pu,
          v_max_pu: this.v_max_pu,
          low_v_nodes: lowV,
          high_v_nodes: highV,
          total_q_cap_kvar: roundN(nodeList.filter((n) => n.btype === "capacitor").reduce((a, n) => a + n.q_kvar, 0), 1),
          total_q_reac_kvar: roundN(nodeList.filter((n) => n.btype === "reactor").reduce((a, n) => a + n.q_kvar, 0), 1),
          temperature_c: this.temperature_c,
          wind_speed_ms: this.wind_speed_ms,
          solar_factor: roundN(this.solar_clear_factor, 2),
          drought_factor: this.inflow_ratio_now,
          spilling_now_kw: roundN(nodeList.filter((n) => n.btype === "hydro").reduce((a, n) => a + n.spillage_kw, 0), 1),
          total_spillage_kwh: this.total_spillage_kwh,
          heat_boost_steps: this.heat_boost_steps,
          wind_lull_steps: this.wind_lull_steps,
          status,
          total_gen_kw: roundN(nodeList.reduce((a, n) => a + Math.max(0, n.output_kw), 0), 1),
          total_demand_kw: roundN(loads.reduce((a, n) => a + n.demand_kw, 0), 1),
          total_shed_now_kw: roundN(loads.reduce((a, n) => a + n.shed_kw, 0), 1),
          total_capex_wan: nodeList.reduce((a, n) => a + n.capex_wan, 0) + lineList.reduce((a, l) => a + l.capex_wan, 0),
          total_cost_yuan: this.total_cost_yuan,
          total_shed_kwh: this.total_shed_kwh,
          max_freq_dev_hz: this.max_freq_dev_hz,
          blackout_zones: blackoutZones,
          tripped_lines: trippedLines,
          overloaded_lines: overloadedLines,
        },
        freq_history: this.freq_history.slice(-96),
        events_log: this.events_log.slice(0, 25),
      };
    }

    // ==================== localStorage 蓝图存档 ====================
    _readStore() {
      try { return JSON.parse(localStorage.getItem("gridcity_saves_v1") || "{}"); } catch { return {}; }
    }
    _writeStore(obj) { localStorage.setItem("gridcity_saves_v1", JSON.stringify(obj)); }

    exportBlueprint(name = "未命名布局") {
      const nodeList = Object.values(this.nodes);
      const lineList = Object.values(this.lines);
      const totalCapex = nodeList.reduce((a, n) => a + n.capex_wan, 0) + lineList.reduce((a, l) => a + l.capex_wan, 0);
      const now = new Date();
      const pad = (x) => String(x).padStart(2, "0");
      return {
        schema: "gridcity_blueprint_v2",
        name: (name || "").trim() || "未命名布局",
        saved_at: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
        map_size_id: this.map_size_id,
        cols: this.cols, rows: this.rows,
        area_km2: roundN(this.cols * this.rows * TILE_AREA_KM2, 1),
        terrain_preset: this.terrain_preset,
        terrain_name: (TERRAIN_PRESETS[this.terrain_preset] || {}).name || this.terrain_preset,
        terrain_seed: this.terrain_seed,
        total_capex_wan: totalCapex,
        env: { season: this.season, hydro_regime: this.hydro_regime, op_mode: this.op_mode, oni: this.oni, controller_mode: this.controller_mode },
        nodes: nodeList.map((n) => ({
          x: n.x, y: n.y, btype: n.btype, level: n.level || 1, extra_tiles: n.extra_tiles || [], label: n.label, capex_wan: n.capex_wan,
          unit_role: n.unit_role, manual_p: n.manual_p, p_set_kw: n.p_set_kw,
          q_set_kvar: n.q_set_kvar, tap_steps: n.tap_steps, oltc_tap: n.oltc_tap,
        })),
        lines: lineList.map((l) => ({ u: l.u, v: l.v, upgraded: l.upgraded, bundled: !!l.bundled, voltage_kv: l.voltage_kv || 10 })),
      };
    }

    loadBlueprintDict(bp) {
      if (!bp || !Array.isArray(bp.nodes)) return { ok: false, error: "蓝图 JSON 格式无效" };
      this.generateNewTerrain(bp.terrain_preset || "canyon_hydro", Number(bp.terrain_seed || 42), false, null, Number(bp.cols || 18), Number(bp.rows || 13));
      this.nodes = {}; this.lines = {}; this._line_seq = 1;
      for (const nd of bp.nodes) {
        const x = Number(nd.x), y = Number(nd.y);
        if (x < 0 || x >= this.cols || y < 0 || y >= this.rows || !BUILDING_CATALOG[nd.btype]) continue;
        const created = this._makeNode(x, y, nd.btype, nd);
        this.nodes[created.id] = created;
      }
      for (const ld of bp.lines || []) {
        if (this.nodes[ld.u] && this.nodes[ld.v]) {
          const r = this.addLine(ld.u, ld.v, true, true, true);
          if (r.ok) {
            const createdLine = Object.values(this.lines).find((l) => (l.u === ld.u && l.v === ld.v) || (l.u === ld.v && l.v === ld.u));
            if (createdLine) {
              if (ld.upgraded) createdLine.upgraded = true;
              if (ld.bundled) createdLine.bundled = true;
              if (ld.voltage_kv === 35) createdLine.voltage_kv = 35;
              this._recomputeLineParams(createdLine);
            }
          }
        }
      }
      const env = bp.env || {};
      if (SEASONS[env.season]) this.season = env.season;
      if (HYDRO_REGIMES[env.hydro_regime]) this.hydro_regime = env.hydro_regime;
      if (OP_MODES[env.op_mode]) this.op_mode = env.op_mode;
      if (env.oni !== undefined) this.oni = clip(Number(env.oni), 0, 3.5);
      if (env.controller_mode === "pid" || env.controller_mode === "mpc") this.controller_mode = env.controller_mode;

      this.step_idx = 0; this.frequency_hz = 50;
      this.pending_day_report = null; this.game_over = null;
      this.clouds = [{ id: "c_init_1", x: -1.5, y: 2.2, vx: 0.15, vy: 0.05, radius: 2.5, density: 0.78 }];
      Object.values(this.nodes).forEach((n) => {
        n.soc = n.btype === "hydro" || n.btype === "pumped_hydro" ? 0.62 : 0.55;
        n.gt_prev_kw = n.btype === "gt" ? 120 : 0;
      });
      this._evaluateStaticConnectivity();
      this._solveCurrentSnapshot(false);
      this._log("NORMAL", `📂 已载入蓝图「${bp.name || "导入布局"}」，时钟重置为 00:00！`);
      return { ok: true, state: this.getState() };
    }

    listSaves() {
      const store = this._readStore();
      return Object.entries(store).map(([id, d]) => ({
        id, name: d.name || id, saved_at: d.saved_at || "",
        terrain_preset: d.terrain_preset || "canyon_hydro",
        terrain_name: d.terrain_name || "地形",
        cols: d.cols || 18, rows: d.rows || 13,
        area_km2: d.area_km2 || roundN((d.cols || 18) * (d.rows || 13) * TILE_AREA_KM2, 1),
        total_capex_wan: d.total_capex_wan || 0,
      })).sort((a, b) => (b.saved_at || "").localeCompare(a.saved_at || ""));
    }

    saveToLocal(name) {
      const store = this._readStore();
      const id = `bp_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
      const bp = this.exportBlueprint(name); bp.id = id;
      store[id] = bp; this._writeStore(store);
      this._log("NORMAL", `💾 已保存蓝图「${bp.name}」`);
      return { ok: true, id, saves: this.listSaves() };
    }
    loadFromLocal(id) { const s = this._readStore(); return s[id] ? this.loadBlueprintDict(s[id]) : { ok: false, error: "存档不存在" }; }
    getSaveBlueprint(id) { return this._readStore()[id] || null; }
    deleteSave(id) { const s = this._readStore(); delete s[id]; this._writeStore(s); return { ok: true, saves: this.listSaves() }; }
    importAndSave(bp, save = true) {
      const res = this.loadBlueprintDict(bp);
      if (!res.ok) return res;
      if (save) this.saveToLocal(bp.name || "导入蓝图");
      return { ok: true, state: res.state, saves: this.listSaves() };
    }
  }

  const sim = new BrowserCitySandbox();
  window.OFFLINE_GRID_API = {
    sim,
    async request(method, url, body = {}) {
      if (method === "GET" && url === "/api/city/state") return sim.getState();
      if (method === "GET" && url === "/api/city/saves") return { saves: sim.listSaves() };
      if (method === "POST" && url === "/api/city/step") return sim.advance(body.n_steps || 1);
      if (method === "POST" && url === "/api/city/build") return sim.placeBuilding(body.x, body.y, body.btype);
      if (method === "POST" && url === "/api/city/demolish") return sim.removeAt(body.x, body.y);
      if (method === "POST" && url === "/api/city/line/add") return sim.addLine(body.u, body.v);
      if (method === "POST" && url === "/api/city/line/remove") return sim.removeLine(body.line_id);
      if (method === "POST" && url === "/api/city/line/action") return sim.repairOrUpgradeLine(body.line_id, body.action);
      if (method === "POST" && url === "/api/city/node/upgrade") return sim.upgradeNode(body.node_id);
      if (method === "POST" && url === "/api/city/game/start") return sim.startNewGame(body);
      if (method === "POST" && url === "/api/city/game/next_day") return sim.proceedNextDay();
      if (method === "POST" && url === "/api/city/game/mode") return sim.setAppMode(body.mode);
      if (method === "POST" && url === "/api/city/preset") {
        if (body.preset === "clear") return sim.clearPowerAssets();
        if (body.preset === "reset_time") return sim.resetSimulationOnly();
        return sim.generateNewTerrain(sim.terrain_preset, sim.terrain_seed, true, sim.map_size_id);
      }
      if (method === "POST" && url === "/api/city/config") return sim.setSeasonAndMode(body);
      if (method === "POST" && url === "/api/city/node/control") return sim.updateNodeControl(body);
      if (method === "POST" && url === "/api/city/disaster") return sim.triggerDisaster(body.kind);
      if (method === "POST" && url === "/api/city/terrain") return sim.generateNewTerrain(body.preset, body.seed, body.auto_populate !== false, body.map_size_id);
      if (method === "POST" && url === "/api/city/saves") return sim.saveToLocal(body.name);
      if (method === "POST" && url === "/api/city/saves/import") return sim.importAndSave(body.blueprint, body.save_to_disk !== false);

      const loadM = url.match(/^\/api\/city\/saves\/([^/]+)\/load$/);
      if (method === "POST" && loadM) return sim.loadFromLocal(loadM[1]);
      const delM = url.match(/^\/api\/city\/saves\/([^/]+)$/);
      if (method === "DELETE" && delM) return sim.deleteSave(delM[1]);
      throw new Error(`Unsupported offline route: ${method} ${url}`);
    },
    exportJsonFile(saveId, fileName) {
      const bp = sim.getSaveBlueprint(saveId);
      if (!bp) return;
      const blob = new Blob([JSON.stringify(bp, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${fileName || saveId}.json`;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },
  };
})();
