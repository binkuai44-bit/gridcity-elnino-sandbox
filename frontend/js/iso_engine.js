/**
 * Three.js 真 3D 水力侵蚀地形 + 24h 昼夜天气粒子 + 电力故障动画渲染引擎 (60fps)
 *
 * 核心特性：
 * 1. 地形与建造格解耦：6× 超采样精细网格 + Domain Warping 山脊噪声 + 水滴水力侵蚀 (Hydraulic Erosion) +
 *    Catmull-Rom 平滑蜿蜒河谷与半透明动态水波河面 + 3D 地质剖面厚底座 + Instanced 低多边形松林与山岩；
 * 2. 《城市：天际线》自由 3D 相机：左键点击交互/左键拖拽平移、右键拖拽 360° 自由旋转与俯仰、滚轮/双指缩放、Q/E 旋转；
 * 3. 12 类精细 3D 电力与城市模型：旋转风机、升降库容水坝+泄洪水雾、抽蓄压力钢管、冒烟燃机、呼吸发光储能、
 *    电容/电抗投切冲击波、变电站龙门架、夜晚亮起万家灯火的 CBD/医院/居民楼（停电瞬间熄灯+红灯警报）；
 * 4. 真实防穿模悬链线 3D 输电走廊（长跨距自动立铁塔、35kV 金紫高压电晕、双分裂双股导线、3D 潮流能量球）；
 * 5. 全套动态天气与电力故障特效：24h 太阳轨迹与实时阴影、3D 山脊风场流线、体积积雨云+云下暴雨/冬季飘雪/热浪微粒、
 *    跳闸分叉闪电劈落 + 高压电弧火花飞溅 + 镜头微震 + >95% 过载导线发红冒烟 + UVLS 自动减载浮动告警；
 * 6. 顶栏一键切换「✨ 高特效 / 🍃 省电」档位，双层画布（WebGL 3D + 高清 Retina 2D 文字浮标）保证中文数值极致锐利。
 */

class IsoCityEngine {
  constructor(canvas, callbacks) {
    this.canvas = canvas;
    this.cb = callbacks || {};

    this.state = null;
    this.tool = "inspect";
    this.overlayMode = "terrain"; // terrain | voltage | loss | wind | solar | hydro
    this.manualOverlay = false;
    this.showContours = true;
    this.highQuality = true;

    this.lineStartNodeId = null;
    this.isTouchActive = false;
    this.touchPending = null;
    this.selectedNodeId = null;
    this.selectedLineId = null;
    this.hoverTile = null;
    this.hoverLineId = null;
    this.mouseScreen = { x: 0, y: 0 };

    // 3D 世界比例：1 逻辑格 = 1.0 世界单位
    this.ELEV_SCALE = 0.0115;
    this.BASE_Y = -1.35;
    this.SUB = 6;

    // 360° 轨道相机参数
    this.camTarget = new THREE.Vector3(0, 0.6, 0);
    this.camYaw = -Math.PI * 0.24;   // 经典斜 45° 起始角，支持右键 360° 自由旋转
    this.camPitch = 0.78;            // 俯仰角 (0.38 ~ 1.35 rad)
    this.camDist = 21.0;
    this.titleOrbit = true;
    this._camAnim = null;
    this.focusReticle = null;
    this.shakeTime = 0;
    this.shakeAmp = 0;

    // 交互状态
    this.pointerMode = null;         // "pan" | "orbit"
    this.dragMoved = false;
    this.dragStart = { x: 0, y: 0 };
    this.targetStart = new THREE.Vector3();
    this.yawStart = 0;
    this.pitchStart = 0;
    this.keysDown = new Set();

    // 缓存签名（避免每帧重建静态几何体）
    this._terrainKey = "";
    this._terrainColorKey = "";
    this._nodesTopoKey = "";
    this._linesTopoKey = "";
    this._prevTrippedSet = null;
    this._prevNodeTaps = {};
    this._prevPoweredMap = {};
    this._knownNodeIds = new Set();
    this._prevNodeLevels = {};
    this._externalExpandPreview = null;
    this._pbrTex = null;
    this._seamLineMat = null;
    this._prevUvlsStep = -1;
    this._lastGameEventSeq = 0;

    // 高精侵蚀地形采样表
    this.fineCols = 0;
    this.fineRows = 0;
    this.fineH = null;
    this.riverCurve = null;

    // 动态对象池
    this.nodeGroups = {};
    this.lineObjs = {};
    this.cloudGroups = {};
    this.lightnings = [];
    this.sparks = [];
    this.smokePuffs = [];
    this.shockwaves = [];
    this.floatingAlerts = [];

    this.animTime = 0;
    this._lastFrameTs = performance.now();

    this._initOverlayCanvas();
    this._initThree();
    this._initWeatherSystems();
    this._bindInput();
    this._resize();
    window.addEventListener("resize", () => this._resize());
    requestAnimationFrame((t) => this._loop(t));
  }

  _initOverlayCanvas() {
    // 在 WebGL 画布上方挂载透明 2D 高清文字与悬停浮标层
    this.hudCanvas = document.createElement("canvas");
    this.hudCanvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5;";
    if (this.canvas.parentElement) {
      this.canvas.parentElement.appendChild(this.hudCanvas);
    }
    this.hudCtx = this.hudCanvas.getContext("2d");
  }

  _initThree() {
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false });
    }
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x071120);
    this.scene.fog = new THREE.FogExp2(0x071120, 0.014);

    this.camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.2, 160);

    // 环境半球光 + 24h 动态太阳方向光 + 夜间城市微光
    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.68);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.05);
    this.sunLight.position.set(-14, 22, 12);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 1024;
    this.sunLight.shadow.mapSize.height = 1024;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 75;
    const d = 18;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0008;
    this.scene.add(this.sunLight);

    // 场景分层容器
    this.terrainGroup = new THREE.Group();
    this.natureGroup = new THREE.Group();
    this.buildingsGroup = new THREE.Group();
    this.linesGroup = new THREE.Group();
    this.cloudsGroup = new THREE.Group();
    this.vfxGroup = new THREE.Group();
    this.cursorGroup = new THREE.Group();
    this.scene.add(
      this.terrainGroup,
      this.natureGroup,
      this.buildingsGroup,
      this.linesGroup,
      this.cloudsGroup,
      this.vfxGroup,
      this.cursorGroup
    );

    this.raycaster = new THREE.Raycaster();
    this.ndcMouse = new THREE.Vector2();

    // 选址悬浮光标环与按需局部网格
    const ringGeo = new THREE.RingGeometry(0.32, 0.46, 28);
    ringGeo.rotateX(-Math.PI / 2);
    this.cursorRingMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.cursorRing = new THREE.Mesh(ringGeo, this.cursorRingMat);
    this.cursorRing.visible = false;
    this.cursorGroup.add(this.cursorRing);

    this.localGridLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthTest: false })
    );
    this.localGridLines.visible = false;
    this.cursorGroup.add(this.localGridLines);

    // Lv.2 跨格扩建二期预留位 3D 虚线高亮框
    this.expandPreviewLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.92, depthTest: false })
    );
    this.expandPreviewLines.visible = false;
    this.cursorGroup.add(this.expandPreviewLines);

    // 拉电线预览虚线
    this.previewLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.9, depthTest: false })
    );
    this.previewLine.visible = false;
    this.cursorGroup.add(this.previewLine);
  }

  _initWeatherSystems() {
    // 1. 3D 山脊风场流线 (85 条流动空气丝带)
    this.WIND_COUNT = 85;
    this.windParticles = [];
    const windPos = new Float32Array(this.WIND_COUNT * 6);
    for (let i = 0; i < this.WIND_COUNT; i++) {
      this.windParticles.push({
        gx: Math.random() * 18,
        gy: Math.random() * 13,
        alt: 0.45 + Math.random() * 1.9,
        spd: 0.7 + Math.random() * 0.65,
        len: 0.55 + Math.random() * 0.65,
      });
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute("position", new THREE.BufferAttribute(windPos, 3));
    this.windMat = new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.34 });
    this.windLines = new THREE.LineSegments(windGeo, this.windMat);
    this.vfxGroup.add(this.windLines);

    // 2. 降雨 / 冬季飘雪 / 热浪上升微粒系统
    this.PRECIP_COUNT = 260;
    const pPos = new Float32Array(this.PRECIP_COUNT * 3);
    this.precipMeta = [];
    for (let i = 0; i < this.PRECIP_COUNT; i++) {
      this.precipMeta.push({
        ox: (Math.random() - 0.5) * 22,
        oz: (Math.random() - 0.5) * 16,
        y: Math.random() * 6.5,
        spd: 0.7 + Math.random() * 0.6,
        phase: Math.random() * Math.PI * 2,
      });
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
    this.precipMat = new THREE.PointsMaterial({
      color: 0xbae6fd,
      size: 0.11,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    this.precipPoints = new THREE.Points(pGeo, this.precipMat);
    this.vfxGroup.add(this.precipPoints);

    // 3. 共享几何体缓存（用于火花、烟雾、瀑布水雾、潮流能量球）
    this._sharedSphereGeo = new THREE.SphereGeometry(0.085, 8, 8);
    this._sharedSparkGeo = new THREE.BoxGeometry(0.07, 0.07, 0.07);
    this._sharedRingGeo = new THREE.RingGeometry(0.2, 0.32, 24);
    this._sharedRingGeo.rotateX(-Math.PI / 2);
  }

  // ==================== 外部公开接口（100% 兼容 city_app.js） ====================
  setVfxQuality(high) {
    this.highQuality = !!high;
    this.renderer.shadowMap.enabled = this.highQuality;
    this.sunLight.castShadow = this.highQuality;
    this.windLines.visible = this.highQuality;
    this._resize();
    return this.highQuality;
  }

  toggleVfxQuality() {
    return this.setVfxQuality(!this.highQuality);
  }

  setState(state) {
    if (!state) return;
    const dimsChanged = !this.state || state.cols !== this.state.cols || state.rows !== this.state.rows;
    this._detectEventsForVfxAndSfx(state);
    this.state = state;

    const tKey = `${state.cols}x${state.rows}_${state.terrain_preset}_${state.terrain_seed}`;
    if (tKey !== this._terrainKey) {
      this._terrainKey = tKey;
      this._buildErodedTerrain(state);
      this._nodesTopoKey = "";
      this._linesTopoKey = "";
    }

    const cKey = `${tKey}_${this.overlayMode}_${state.sim ? state.sim.season : "summer"}_${state.nodes.length}`;
    if (cKey !== this._terrainColorKey) {
      this._terrainColorKey = cKey;
      this._updateTerrainColors();
      this._rebuildForestAndRocks();
    }

    const nKey = state.nodes
      .map((n) => `${n.id}:${n.btype}:${n.level || 1}:${(n.extra_tiles || []).map((t) => `${t.x}_${t.y}`).join(",")}`)
      .join("|");
    if (nKey !== this._nodesTopoKey) {
      this._nodesTopoKey = nKey;
      this._rebuildBuildings3D();
      this._rebuildForestAndRocks();
    }

    const lKey = state.lines
      .map((l) => `${l.id}:${l.u}-${l.v}:${l.upgraded ? 1 : 0}:${l.bundled ? 1 : 0}:${l.voltage_kv || 10}:${l.tripped ? 1 : 0}`)
      .join("|");
    if (lKey !== this._linesTopoKey) {
      this._linesTopoKey = lKey;
      this._rebuildLines3D();
    }

    if (dimsChanged) this.centerCamera();
  }

  setTool(tool) {
    this.tool = tool;
    this.lineStartNodeId = null;
    this.clearTouchPending();
    this.canvas.style.cursor = tool === "inspect" ? "grab" : "crosshair";
    if (!this.manualOverlay) {
      if (tool === "wind") this.overlayMode = "wind";
      else if (tool === "pv") this.overlayMode = "solar";
      else if (tool === "hydro" || tool === "pumped_hydro") this.overlayMode = "hydro";
      else if (tool === "capacitor" || tool === "reactor") this.overlayMode = "voltage";
      else this.overlayMode = "terrain";
      this._terrainColorKey = "";
      if (this.state) this._updateTerrainColors();
      if (this.cb.onOverlayAutoChange) this.cb.onOverlayAutoChange(this.overlayMode);
    }
    this._updateCursorVisuals();
  }

  setOverlay(mode, isManual = true) {
    this.overlayMode = mode;
    this.manualOverlay = isManual && mode !== "terrain";
    this._terrainColorKey = "";
    if (this.state) this._updateTerrainColors();
  }

  setContours(flag) {
    this.showContours = !!flag;
    if (this.contourLines) this.contourLines.visible = this.showContours;
  }

  setExpansionPreviewTile(tile) {
    this._externalExpandPreview = tile && tile.x !== undefined ? { x: tile.x, y: tile.y } : null;
    this._updateExpandPreviewBox();
  }

  setTitleOrbit(flag) {
    this.titleOrbit = !!flag;
  }

  centerCamera() {
    this._camAnim = null;
    const cols = this.state ? this.state.cols : 18;
    const rows = this.state ? this.state.rows : 13;
    this.camTarget.set(0.7, 0.55, 0.2);
    this.camYaw = -Math.PI * 0.23;
    this.camPitch = 0.78;
    this.camDist = Math.max(cols, rows) * 1.18;
    this._updateCameraTransform();
  }

  _flyCameraTo(targetVec3, targetDist = 11.2, duration = 0.52) {
    this._camAnim = {
      startTs: null,
      dur: duration,
      fromTarget: this.camTarget.clone(),
      toTarget: targetVec3.clone(),
      fromDist: this.camDist,
      toDist: Math.max(8.2, Math.min(14.5, targetDist)),
      fromPitch: this.camPitch,
      toPitch: 0.72,
    };
  }

  focusGridTile(gx, gy, zoomDist = 11.0, reticleColor = "#fbbf24") {
    if (!this.state) return;
    const wp = this.gridToWorld(gx + 0.5, gy + 0.5, null, 0.35);
    this._flyCameraTo(wp, zoomDist, 0.52);
    const hex = reticleColor === "#ef4444" ? 0xef4444 : 0xfbbf24;
    this._spawnShockwave(wp.clone().add(new THREE.Vector3(0, 0.12, 0)), hex, 2.5);
    this.focusReticle = { worldPos: wp.clone().add(new THREE.Vector3(0, 0.45, 0)), color: reticleColor, life: 3.4, maxLife: 3.4 };
  }

  focusLine(lineId, zoomDist = 11.4, reticleColor = "#ef4444") {
    if (!this.state) return;
    const obj = this.lineObjs[lineId];
    let mid = null;
    if (obj && obj.curve) {
      mid = obj.curve.getPoint(0.5);
    } else {
      const l = (this.state.lines || []).find((x) => x.id === lineId);
      if (l) {
        const nu = this.state.nodes.find((n) => n.id === l.u);
        const nv = this.state.nodes.find((n) => n.id === l.v);
        if (nu && nv) mid = this.gridToWorld((nu.x + nv.x) * 0.5 + 0.5, (nu.y + nv.y) * 0.5 + 0.5, null, 0.5);
      }
    }
    if (!mid) return;
    this._flyCameraTo(mid, zoomDist, 0.54);
    const hex = reticleColor === "#f59e0b" ? 0xf59e0b : 0xef4444;
    this._spawnShockwave(mid.clone(), hex, 2.8);
    this._spawnShockwave(mid.clone(), 0xfef08a, 1.7);
    this.focusReticle = { worldPos: mid.clone(), color: reticleColor, life: 3.6, maxLife: 3.6 };
  }

  _resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(300, rect.width);
    this.h = Math.max(240, rect.height);
    const maxDpr = this.highQuality ? 2.0 : 1.15;
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.w, this.h, false);

    const hudDpr = window.devicePixelRatio || 1;
    this.hudCanvas.width = Math.floor(this.w * hudDpr);
    this.hudCanvas.height = Math.floor(this.h * hudDpr);
    this.hudCtx.setTransform(hudDpr, 0, 0, hudDpr, 0, 0);

    this.camera.aspect = this.w / this.h;
    this.camera.updateProjectionMatrix();
    this._updateCameraTransform();
  }

  _updateCameraTransform() {
    const cp = Math.cos(this.camPitch);
    const sp = Math.sin(this.camPitch);
    const ox = this.camDist * cp * Math.sin(this.camYaw);
    const oy = this.camDist * sp;
    const oz = this.camDist * cp * Math.cos(this.camYaw);

    let sx = 0, sy = 0, sz = 0;
    if (this.shakeTime > 0) {
      const mag = this.shakeAmp * (this.shakeTime / 0.42);
      sx = (Math.random() - 0.5) * mag;
      sy = (Math.random() - 0.5) * mag;
      sz = (Math.random() - 0.5) * mag;
    }

    this.camera.position.set(this.camTarget.x + ox + sx, this.camTarget.y + oy + sy, this.camTarget.z + oz + sz);
    this.camera.lookAt(this.camTarget.x + sx * 0.5, this.camTarget.y + sy * 0.5, this.camTarget.z + sz * 0.5);
  }

  // ==================== 坐标变换与高精高度采样 ====================
  _sampleFineElevM(gx, gy) {
    if (!this.fineH || !this.state) return 30;
    const fx = Math.max(0, Math.min(this.fineCols, gx * this.SUB));
    const fy = Math.max(0, Math.min(this.fineRows, gy * this.SUB));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(this.fineCols, x0 + 1);
    const y1 = Math.min(this.fineRows, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const h00 = this.fineH[y0 * (this.fineCols + 1) + x0];
    const h10 = this.fineH[y0 * (this.fineCols + 1) + x1];
    const h01 = this.fineH[y1 * (this.fineCols + 1) + x0];
    const h11 = this.fineH[y1 * (this.fineCols + 1) + x1];
    return (1 - ty) * ((1 - tx) * h00 + tx * h10) + ty * ((1 - tx) * h01 + tx * h11);
  }

  gridToWorld(gx, gy, elevM = null, extraY = 0) {
    const cols = this.state ? this.state.cols : 18;
    const rows = this.state ? this.state.rows : 13;
    const hM = elevM !== null ? elevM : this._sampleFineElevM(gx, gy);
    return new THREE.Vector3(gx - cols * 0.5, hM * this.ELEV_SCALE + extraY, gy - rows * 0.5);
  }

  worldToScreen(vec3) {
    const v = vec3.clone().project(this.camera);
    if (v.z > 1.0) return null;
    return {
      x: (v.x * 0.5 + 0.5) * this.w,
      y: (-v.y * 0.5 + 0.5) * this.h,
    };
  }

  // ==================== 1. 超采样水力侵蚀 3D 地形与平滑蜿蜒河流 ====================
  _hash2(x, y, seed) {
    const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return n - Math.floor(n);
  }

  _valueNoise2D(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = this._hash2(xi, yi, seed);
    const b = this._hash2(xi + 1, yi, seed);
    const c = this._hash2(xi, yi + 1, seed);
    const d = this._hash2(xi + 1, yi + 1, seed);
    return (1 - v) * ((1 - u) * a + u * b) + v * ((1 - u) * c + u * d);
  }

  _warpedRidgeFbm(x, y, seed) {
    // Domain Warping 褶皱山脉分形噪声
    const wx = x + 0.65 * (this._valueNoise2D(x * 0.8 + 3.1, y * 0.8 + 1.7, seed) - 0.5);
    const wy = y + 0.65 * (this._valueNoise2D(x * 0.8 + 8.3, y * 0.8 + 5.9, seed + 17) - 0.5);
    let sum = 0, amp = 0.55, freq = 1.0, norm = 0;
    for (let o = 0; o < 4; o++) {
      const n = this._valueNoise2D(wx * freq, wy * freq, seed + o * 31);
      const ridge = 1.0 - Math.abs(n * 2 - 1);
      sum += amp * (0.55 * ridge * ridge + 0.45 * n);
      norm += amp;
      amp *= 0.5;
      freq *= 2.05;
    }
    return sum / norm;
  }

  _clearGroup(grp) {
    while (grp.children.length > 0) {
      const ch = grp.children.pop();
      if (ch.geometry && ch.geometry !== this._sharedSphereGeo && ch.geometry !== this._sharedSparkGeo && ch.geometry !== this._sharedRingGeo) {
        ch.geometry.dispose();
      }
      if (ch.material) {
        if (Array.isArray(ch.material)) ch.material.forEach((m) => m.dispose());
        else ch.material.dispose();
      }
    }
  }

  _buildErodedTerrain(state) {
    this._clearGroup(this.terrainGroup);
    const { cols, rows, vertex_elev, tiles, terrain_seed, river_path } = state;
    const SUB = this.SUB;
    const fCols = cols * SUB;
    const fRows = rows * SUB;
    this.fineCols = fCols;
    this.fineRows = fRows;
    const stride = fCols + 1;
    const fineH = new Float32Array((fRows + 1) * stride);

    // A. 宏观高程双线性平滑插值 + Domain Warping 山脊细节叠加
    for (let fy = 0; fy <= fRows; fy++) {
      const gy = fy / SUB;
      const ty0 = Math.min(rows - 1, Math.floor(gy));
      const ty1 = Math.min(rows, ty0 + 1);
      const sy = gy - ty0;
      const uy = sy * sy * (3 - 2 * sy);
      for (let fx = 0; fx <= fCols; fx++) {
        const gx = fx / SUB;
        const tx0 = Math.min(cols - 1, Math.floor(gx));
        const tx1 = Math.min(cols, tx0 + 1);
        const sx = gx - tx0;
        const ux = sx * sx * (3 - 2 * sx);

        const h00 = vertex_elev[ty0][tx0];
        const h10 = vertex_elev[ty0][tx1];
        const h01 = vertex_elev[ty1][tx0];
        const h11 = vertex_elev[ty1][tx1];
        let h = (1 - uy) * ((1 - ux) * h00 + ux * h10) + uy * ((1 - ux) * h01 + ux * h11);

        // 在中高海拔叠加细腻褶皱山脊，平坦城区盆地保持平整好建楼
        const tile = tiles[Math.min(rows - 1, Math.floor(gy))][Math.min(cols - 1, Math.floor(gx))];
        const mountainMask = tile.biome === "urban" ? 0.08 : Math.max(0.12, Math.min(1.0, (h - 48) / 180));
        const detail = (this._warpedRidgeFbm(gx * 0.48, gy * 0.48, terrain_seed) - 0.45) * 78 * mountainMask;
        fineH[fy * stride + fx] = Math.max(12, h + detail);
      }
    }

    // B. 粒子水滴水力侵蚀 (Particle Hydraulic Erosion — 冲刷真实 V 型山谷沟壑与冲积扇！)
    let rng = terrain_seed * 16807 + 13;
    const nextRand = () => {
      rng = (rng * 48271) % 2147483647;
      return (rng & 0x7fffffff) / 2147483647;
    };
    const droplets = 480;
    for (let d = 0; d < droplets; d++) {
      let px = 1 + nextRand() * (fCols - 2);
      let py = 1 + nextRand() * (fRows - 2);
      let dirX = 0, dirY = 0, speed = 1.0, water = 1.0, sediment = 0.0;

      for (let step = 0; step < 26; step++) {
        const ix = Math.floor(px), iy = Math.floor(py);
        if (ix < 1 || ix >= fCols - 1 || iy < 1 || iy >= fRows - 1) break;
        const u = px - ix, v = py - iy;
        const idx00 = iy * stride + ix;
        const h00 = fineH[idx00], h10 = fineH[idx00 + 1];
        const h01 = fineH[idx00 + stride], h11 = fineH[idx00 + stride + 1];
        const hHere = (1 - v) * ((1 - u) * h00 + u * h10) + v * ((1 - u) * h01 + u * h11);

        const gradX = (h10 - h00) * (1 - v) + (h11 - h01) * v;
        const gradY = (h01 - h00) * (1 - u) + (h11 - h10) * u;

        dirX = dirX * 0.25 - gradX * 0.75;
        dirY = dirY * 0.25 - gradY * 0.75;
        const len = Math.hypot(dirX, dirY);
        if (len < 1e-4) break;
        dirX /= len; dirY /= len;

        const nx = px + dirX, ny = py + dirY;
        const nix = Math.floor(nx), niy = Math.floor(ny);
        if (nix < 1 || nix >= fCols - 1 || niy < 1 || niy >= fRows - 1) break;
        const nu = nx - nix, nv = ny - niy;
        const nIdx = niy * stride + nix;
        const hNew =
          (1 - nv) * ((1 - nu) * fineH[nIdx] + nu * fineH[nIdx + 1]) +
          nv * ((1 - nu) * fineH[nIdx + stride] + nu * fineH[nIdx + stride + 1]);

        const dH = hNew - hHere;
        const cap = Math.max(-dH, 0.2) * speed * water * 2.8;
        if (sediment > cap || dH > 0) {
          const dep = dH > 0 ? Math.min(dH, sediment) : (sediment - cap) * 0.32;
          sediment -= dep;
          fineH[idx00] += dep * (1 - u) * (1 - v);
          fineH[idx00 + 1] += dep * u * (1 - v);
          fineH[idx00 + stride] += dep * (1 - u) * v;
          fineH[idx00 + stride + 1] += dep * u * v;
        } else {
          const ero = Math.min((cap - sediment) * 0.28, -dH * 0.85, 6.5);
          sediment += ero;
          fineH[idx00] -= ero * (1 - u) * (1 - v);
          fineH[idx00 + 1] -= ero * u * (1 - v);
          fineH[idx00 + stride] -= ero * (1 - u) * v;
          fineH[idx00 + stride + 1] -= ero * u * v;
        }
        speed = Math.sqrt(Math.max(0.1, speed * speed - dH * 0.15));
        water *= 0.94;
        px = nx; py = ny;
      }
    }

    // C. 平滑蜿蜒河谷下切 + Catmull-Rom 3D 水面丝带生成
    this.riverCurve = null;
    this.waterfallSpots = [];
    if (river_path && river_path.length >= 2) {
      const ctrlPts = [];
      let prevElev = 9999;
      river_path.forEach(([rx, ry], idx) => {
        const rawE = tiles[ry][rx].elevation_m;
        const monoE = Math.min(prevElev, rawE);
        prevElev = monoE;
        const ox = idx === 0 ? 0 : (this._hash2(rx, ry, terrain_seed + 5) - 0.5) * 0.26;
        const oy = idx === river_path.length - 1 ? 0 : (this._hash2(ry, rx, terrain_seed + 9) - 0.5) * 0.22;
        ctrlPts.push(new THREE.Vector3(rx + 0.5 + ox, monoE, ry + 0.5 + oy));
        if (tiles[ry][rx].head_m >= 26) {
          this.waterfallSpots.push({ gx: rx + 0.5 + ox, gy: ry + 0.5 + oy, elevM: monoE, headM: tiles[ry][rx].head_m });
        }
      });
      // 延伸首尾到地图边界，让河流自然出入版图
      const first = ctrlPts[0].clone(); first.z = -0.1; first.y += 8;
      const last = ctrlPts[ctrlPts.length - 1].clone(); last.z = rows + 0.1; last.y = Math.max(10, last.y - 4);
      const allPts = [first, ...ctrlPts, last];
      this.riverCurve = new THREE.CatmullRomCurve3(allPts);

      const samples = this.riverCurve.getPoints(150);
      for (let fy = 0; fy <= fRows; fy++) {
        const gy = fy / SUB;
        for (let fx = 0; fx <= fCols; fx++) {
          const gx = fx / SUB;
          let minDist = 999, rivElev = 30;
          for (let s = 0; s < samples.length; s++) {
            const d = Math.hypot(gx - samples[s].x, gy - samples[s].z);
            if (d < minDist) { minDist = d; rivElev = samples[s].y; }
          }
          if (minDist < 1.15) {
            const t = minDist / 1.15;
            const carve = (1 - t * t) * (minDist < 0.42 ? 1.0 : 0.72);
            const bedTarget = rivElev - (minDist < 0.44 ? 14 : 5);
            const cur = fineH[fy * stride + fx];
            fineH[fy * stride + fx] = cur * (1 - carve) + Math.min(cur, bedTarget) * carve;
          }
        }
      }
      this._riverSamples = samples;
    }

    this.fineH = fineH;

    // D. 构建高精 3D 地形网格 (BufferGeometry + 顶点颜色)
    const geo = new THREE.PlaneGeometry(cols, rows, fCols, fRows);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, fineH[i] * this.ELEV_SCALE);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    this.terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.04,
      flatShading: false,
    });
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = true;
    this.terrainGroup.add(this.terrainMesh);

    // E. 构建平滑半透明 3D 河流丝带水面网格
    if (this._riverSamples && this._riverSamples.length > 2) {
      this._buildRiverWaterMesh(cols, rows);
    }

    // F. 构建 3D 沙盘厚地质剖面底座 (Skirt Pedestal)
    this._buildDioramaSkirt(cols, rows, fCols, fRows, stride);

    // G. 构建 3D 等高线图层
    this._buildContourLines3D(cols, rows, fCols, fRows, stride);
  }

  _buildRiverWaterMesh(cols, rows) {
    const pts = this._riverSamples;
    const segs = pts.length - 1;
    const positions = new Float32Array((segs + 1) * 2 * 3);
    const uvs = new Float32Array((segs + 1) * 2 * 2);
    const indices = [];
    this._riverBaseVerts = [];

    for (let i = 0; i <= segs; i++) {
      const p = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(segs, i + 1)];
      let tx = next.x - prev.x, tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len; tz /= len;
      const nx = -tz, nz = tx;

      const wx = p.x - cols * 0.5;
      const wz = p.z - rows * 0.5;
      const wy = (p.y - 3.5) * this.ELEV_SCALE;
      this._riverBaseVerts.push({ wx, wy, wz, nx, nz, t: i / segs });

      const halfW = 0.40;
      const vIdx = i * 6;
      positions[vIdx] = wx - nx * halfW;
      positions[vIdx + 1] = wy;
      positions[vIdx + 2] = wz - nz * halfW;
      positions[vIdx + 3] = wx + nx * halfW;
      positions[vIdx + 4] = wy;
      positions[vIdx + 5] = wz + nz * halfW;

      uvs[i * 4] = 0; uvs[i * 4 + 1] = i * 0.25;
      uvs[i * 4 + 2] = 1; uvs[i * 4 + 3] = i * 0.25;

      if (i < segs) {
        const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
        indices.push(a, c, b, b, c, d);
      }
    }

    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    rGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    rGeo.setIndex(indices);
    rGeo.computeVertexNormals();

    this.riverMat = new THREE.MeshStandardMaterial({
      color: 0x0369a1,
      emissive: 0x075985,
      emissiveIntensity: 0.22,
      roughness: 0.14,
      metalness: 0.42,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
    });
    this.riverMesh = new THREE.Mesh(rGeo, this.riverMat);
    this.riverMesh.receiveShadow = true;
    this.terrainGroup.add(this.riverMesh);
  }

  _buildDioramaSkirt(cols, rows, fCols, fRows, stride) {
    const verts = [];
    const addQuad = (x1, y1, z1, x2, y2, z2) => {
      verts.push(
        x1, y1, z1, x2, y2, z2, x2, this.BASE_Y, z2,
        x1, y1, z1, x2, this.BASE_Y, z2, x1, this.BASE_Y, z1
      );
    };
    const hw = cols * 0.5, hd = rows * 0.5;
    // 南边 (fy = fRows) & 北边 (fy = 0)
    for (let fx = 0; fx < fCols; fx++) {
      const x1 = (fx / this.SUB) - hw, x2 = ((fx + 1) / this.SUB) - hw;
      addQuad(x1, this.fineH[fRows * stride + fx] * this.ELEV_SCALE, hd, x2, this.fineH[fRows * stride + fx + 1] * this.ELEV_SCALE, hd);
      addQuad(x2, this.fineH[fx + 1] * this.ELEV_SCALE, -hd, x1, this.fineH[fx] * this.ELEV_SCALE, -hd);
    }
    // 东边 (fx = fCols) & 西边 (fx = 0)
    for (let fy = 0; fy < fRows; fy++) {
      const z1 = (fy / this.SUB) - hd, z2 = ((fy + 1) / this.SUB) - hd;
      addQuad(hw, this.fineH[fy * stride + fCols] * this.ELEV_SCALE, z1, hw, this.fineH[(fy + 1) * stride + fCols] * this.ELEV_SCALE, z2);
      addQuad(-hw, this.fineH[(fy + 1) * stride] * this.ELEV_SCALE, z2, -hw, this.fineH[fy * stride] * this.ELEV_SCALE, z1);
    }

    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    sGeo.computeVertexNormals();
    const sMat = new THREE.MeshStandardMaterial({ color: 0x132036, roughness: 0.92, metalness: 0.08, side: THREE.DoubleSide });
    this.terrainGroup.add(new THREE.Mesh(sGeo, sMat));
  }

  _buildContourLines3D(cols, rows, fCols, fRows, stride) {
    const segVerts = [];
    const hw = cols * 0.5, hd = rows * 0.5;
    const stepM = 55;
    for (let fy = 0; fy < fRows; fy++) {
      const z0 = fy / this.SUB - hd, z1 = (fy + 1) / this.SUB - hd;
      for (let fx = 0; fx < fCols; fx++) {
        const x0 = fx / this.SUB - hw, x1 = (fx + 1) / this.SUB - hw;
        const hNW = this.fineH[fy * stride + fx];
        const hNE = this.fineH[fy * stride + fx + 1];
        const hSE = this.fineH[(fy + 1) * stride + fx + 1];
        const hSW = this.fineH[(fy + 1) * stride + fx];
        const minC = Math.min(hNW, hNE, hSE, hSW);
        const maxC = Math.max(hNW, hNE, hSE, hSW);
        const first = Math.ceil(minC / stepM) * stepM;
        for (let lv = first; lv <= maxC; lv += stepM) {
          if (lv < 45) continue;
          const pts = [];
          const edges = [
            [hNW, hNE, x0, z0, x1, z0],
            [hNE, hSE, x1, z0, x1, z1],
            [hSE, hSW, x1, z1, x0, z1],
            [hSW, hNW, x0, z1, x0, z0],
          ];
          for (const [ha, hb, ax, az, bx, bz] of edges) {
            if ((ha <= lv && hb > lv) || (hb <= lv && ha > lv)) {
              const t = (lv - ha) / (hb - ha);
              pts.push(ax + (bx - ax) * t, lv * this.ELEV_SCALE + 0.018, az + (bz - az) * t);
            }
          }
          if (pts.length >= 6) {
            segVerts.push(pts[0], pts[1], pts[2], pts[3], pts[4], pts[5]);
          }
        }
      }
    }
    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute("position", new THREE.Float32BufferAttribute(segVerts, 3));
    const cMat = new THREE.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.22 });
    this.contourLines = new THREE.LineSegments(cGeo, cMat);
    this.contourLines.visible = this.showContours;
    this.terrainGroup.add(this.contourLines);
  }

  _updateTerrainColors() {
    if (!this.terrainMesh || !this.state) return;
    const { cols, rows, tiles, nodes } = this.state;
    const season = (this.state.sim && this.state.sim.season) || "summer";
    const geo = this.terrainMesh.geometry;
    const colors = geo.attributes.color;
    const normals = geo.attributes.normal;
    const stride = this.fineCols + 1;

    const urbanCoords = new Set();
    nodes.forEach((n) => {
      if (this.state.catalog[n.btype] && this.state.catalog[n.btype].category === "load") {
        urbanCoords.add(`${n.x}_${n.y}`);
      }
    });

    for (let fy = 0; fy <= this.fineRows; fy++) {
      const gy = fy / this.SUB;
      const ty = Math.min(rows - 1, Math.floor(gy));
      for (let fx = 0; fx <= this.fineCols; fx++) {
        const gx = fx / this.SUB;
        const tx = Math.min(cols - 1, Math.floor(gx));
        const idx = fy * stride + fx;
        const h = this.fineH[idx];
        const ny = normals.getY(idx); // 越陡峭 ny 越小 (<0.82 为悬崖裸岩!)
        const tile = tiles[ty][tx];

        let r = 0.12, g = 0.28, b = 0.24;

        if (this.overlayMode === "wind") {
          const t = Math.max(0, Math.min(1, (tile.wind_mult - 0.72) / 0.74));
          r = 0.08 + 0.42 * t * t; g = 0.14 + 0.70 * t; b = 0.26 + 0.72 * t;
        } else if (this.overlayMode === "solar") {
          const t = Math.max(0, Math.min(1, (tile.solar_mult - 0.72) / 0.50));
          r = 0.12 + 0.85 * t; g = 0.16 + 0.60 * t; b = 0.34 - 0.24 * t;
        } else if (this.overlayMode === "hydro") {
          if (tile.is_river) {
            const t = Math.max(0, Math.min(1, (tile.head_m - 8) / 52));
            r = 0.08 + 0.35 * t; g = 0.45 + 0.50 * t; b = 0.75 + 0.24 * t;
          } else {
            const hn = Math.min(1, h / 420);
            r = 0.08 + 0.12 * hn; g = 0.11 + 0.14 * hn; b = 0.17 + 0.18 * hn;
          }
        } else if (this.overlayMode === "voltage" || this.overlayMode === "loss") {
          const hn = Math.min(1, h / 420);
          r = 0.07 + 0.10 * hn; g = 0.10 + 0.12 * hn; b = 0.16 + 0.16 * hn;
        } else {
          // 真实自然生态与坡度岩石混合着色
          const isUrbanPad = urbanCoords.has(`${tx}_${ty}`) || (tile.biome === "urban" && ny > 0.92);
          if (isUrbanPad && Math.abs(gx - (tx + 0.5)) < 0.46 && Math.abs(gy - (ty + 0.5)) < 0.46) {
            r = 0.20; g = 0.25; b = 0.33; // 城市铺装街区广场
          } else if (season === "winter") {
            if (h > 145) { r = 0.82; g = 0.88; b = 0.95; }
            else if (h > 80) { r = 0.44; g = 0.52; b = 0.60; }
            else { r = 0.22; g = 0.29; b = 0.35; }
          } else if (season === "autumn") {
            if (h > 350) { r = 0.80; g = 0.84; b = 0.90; }
            else if (h > 220) { r = 0.52; g = 0.34; b = 0.22; }
            else if (h > 95) { r = 0.58; g = 0.44; b = 0.18; }
            else { r = 0.24; g = 0.34; b = 0.20; }
          } else if (season === "spring") {
            if (h > 365) { r = 0.82; g = 0.87; b = 0.93; }
            else if (h > 230) { r = 0.25; g = 0.42; b = 0.30; }
            else { r = 0.16; g = 0.46; b = 0.28; }
          } else {
            // 夏季：深翠谷地 -> 苍松林带 -> 高山岩甸 -> 415m+ 峰顶积雪（避免大面积过曝纯白）
            if (h > 420) {
              const st = Math.min(1, (h - 420) / 55);
              r = 0.34 + 0.36 * st; g = 0.38 + 0.36 * st; b = 0.42 + 0.38 * st;
            } else if (h > 290) {
              const t = (h - 290) / 130;
              r = 0.16 + 0.18 * t; g = 0.32 + 0.06 * t; b = 0.24 + 0.16 * t;
            } else if (h > 135) {
              r = 0.12; g = 0.33; b = 0.22;
            } else {
              r = 0.11; g = 0.30; b = 0.21;
            }
          }

          // 陡峭山崖与高海拔山脊自动裸露花岗岩灰褐色纹理！
          const rockMask = ny < 0.88 ? Math.min(1, (0.88 - ny) / 0.22) : (h > 330 ? Math.min(0.55, (h - 330) / 140) : 0);
          if (rockMask > 0.01) {
            const strata = 0.88 + 0.16 * Math.sin(h * 0.24 + gx * 1.3);
            const rr = 0.29 * strata, rg = 0.28 * strata, rb = 0.31 * strata;
            r = r * (1 - rockMask) + rr * rockMask;
            g = g * (1 - rockMask) + rg * rockMask;
            b = b * (1 - rockMask) + rb * rockMask;
          }

          // 河岸卵石滩涂柔和过渡
          if (tile.is_river && h < tile.elevation_m + 6) {
            r = r * 0.45 + 0.16; g = g * 0.45 + 0.22; b = b * 0.45 + 0.26;
          }
        }
        colors.setXYZ(idx, r, g, b);
      }
    }
    colors.needsUpdate = true;
  }

  _rebuildForestAndRocks() {
    this._clearGroup(this.natureGroup);
    if (!this.state) return;
    const { cols, rows, tiles, nodes, terrain_seed } = this.state;
    const season = (this.state.sim && this.state.sim.season) || "summer";
    const occupied = new Set();
    nodes.forEach((n) => {
      occupied.add(`${n.x}_${n.y}`);
      (n.extra_tiles || []).forEach((et) => occupied.add(`${et.x}_${et.y}`));
    });

    const treeTransforms = [];
    const rockTransforms = [];
    const dummy = new THREE.Object3D();

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        if (occupied.has(`${x}_${y}`)) continue;
        const tile = tiles[y][x];
        if (tile.is_river || tile.biome === "urban") continue;

        // 每个野外地块按坡度与海拔自然散布 1~3 棵低多边形松树或山岩
        for (let k = 0; k < 3; k++) {
          const r1 = this._hash2(x * 3 + k, y * 5 + k, terrain_seed + 41);
          const r2 = this._hash2(y * 7 + k, x * 2 + k, terrain_seed + 73);
          const gx = x + 0.16 + r1 * 0.68;
          const gy = y + 0.16 + r2 * 0.68;
          const elev = this._sampleFineElevM(gx, gy);
          const pos = this.gridToWorld(gx, gy, elev, 0);

          if (tile.slope_deg <= 25 && elev > 38 && elev < 335 && r1 > 0.34) {
            const sc = 0.72 + (r2 * 0.55);
            dummy.position.copy(pos);
            dummy.rotation.set(0, r1 * Math.PI * 2, 0);
            dummy.scale.set(sc, sc * (0.9 + r1 * 0.35), sc);
            dummy.updateMatrix();
            treeTransforms.push(dummy.matrix.clone());
          } else if (elev >= 240 && r2 > 0.68) {
            const sc = 0.6 + r1 * 0.7;
            dummy.position.copy(pos);
            dummy.rotation.set(r1 * 2, r2 * 3, 0);
            dummy.scale.set(sc * 1.2, sc * 0.75, sc);
            dummy.updateMatrix();
            rockTransforms.push(dummy.matrix.clone());
          }
        }
      }
    }

    if (treeTransforms.length > 0) {
      const foliageCol =
        season === "winter" ? 0xcbd5e1 : season === "autumn" ? 0xd97706 : season === "spring" ? 0x22c55e : 0x15803d;
      const coneGeo = new THREE.ConeGeometry(0.14, 0.42, 6);
      coneGeo.translate(0, 0.25, 0);
      const coneMat = new THREE.MeshStandardMaterial({ color: foliageCol, roughness: 0.88, flatShading: true });
      const trees = new THREE.InstancedMesh(coneGeo, coneMat, treeTransforms.length);
      trees.castShadow = true;
      trees.receiveShadow = true;
      treeTransforms.forEach((m, i) => trees.setMatrixAt(i, m));
      this.natureGroup.add(trees);
    }

    if (rockTransforms.length > 0) {
      const rockGeo = new THREE.DodecahedronGeometry(0.11, 0);
      rockGeo.translate(0, 0.05, 0);
      const rockMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.92, flatShading: true });
      const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockTransforms.length);
      rocks.castShadow = true;
      rockTransforms.forEach((m, i) => rocks.setMatrixAt(i, m));
      this.natureGroup.add(rocks);
    }
  }

  // ==================== 2. 风格 A 写实微缩工业 PBR 纹理与全 13 类设施精模（含 Lv.2 跨格扩建形态进化） ====================
  _ensureStyleAPbrKit() {
    if (this._pbrTex) return this._pbrTex;
    this._seamLineMat = new THREE.LineBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.18,
    });
    const mk = (w, h, fn) => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      fn(c.getContext("2d"), w, h);
      const t = new THREE.CanvasTexture(c);
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      return t;
    };
    this._pbrTex = {
      concretePad: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#64748b";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "rgba(15,23,42,0.34)";
        ctx.lineWidth = 4;
        ctx.strokeRect(3, 3, w - 6, h - 6);
        ctx.strokeStyle = "rgba(255,255,255,0.12)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(w / 2, 4); ctx.lineTo(w / 2, h - 4);
        ctx.moveTo(4, h / 2); ctx.lineTo(w - 4, h / 2);
        ctx.stroke();
      }),
      corrugated: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, 0, w, h);
        for (let x = 0; x < w; x += 12) {
          ctx.fillStyle = "#cbd5e1"; ctx.fillRect(x, 0, 5, h);
          ctx.fillStyle = "#f8fafc"; ctx.fillRect(x + 5, 0, 2, h);
          ctx.fillStyle = "#94a3b8"; ctx.fillRect(x + 10, 0, 2, h);
        }
        ctx.strokeStyle = "rgba(15,23,42,0.22)";
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, w - 4, h - 4);
      }),
      chimneyStripe: mk(64, 128, (ctx, w, h) => {
        const bands = 6, bh = h / bands;
        for (let i = 0; i < bands; i++) {
          ctx.fillStyle = i % 2 === 0 ? "#dc2626" : "#f1f5f9";
          ctx.fillRect(0, i * bh, w, bh + 1);
          ctx.fillStyle = "rgba(0,0,0,0.08)";
          ctx.fillRect(0, i * bh, w, 3);
        }
      }),
      solarGrid: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#172554";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#1d4ed8";
        for (let y = 4; y < h; y += 20) {
          for (let x = 4; x < w; x += 20) {
            ctx.fillRect(x, y, 16, 16);
          }
        }
        ctx.strokeStyle = "rgba(191,219,254,0.45)";
        ctx.lineWidth = 2;
        for (let i = 0; i <= w; i += 20) {
          ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, h); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(w, i); ctx.stroke();
        }
      }),
      coilWrap: mk(64, 128, (ctx, w, h) => {
        ctx.fillStyle = "#b45309";
        ctx.fillRect(0, 0, w, h);
        for (let y = 0; y < h; y += 8) {
          ctx.fillStyle = "#d97706"; ctx.fillRect(0, y, w, 4);
          ctx.fillStyle = "#78350f"; ctx.fillRect(0, y + 6, w, 2);
        }
      }),
      hospitalWin: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#cbd5e1";
        for (let y = 0; y < h; y += 32) ctx.fillRect(0, y, w, 4);
        for (let y = 8; y < h; y += 32) {
          for (let x = 8; x < w; x += 24) {
            ctx.fillStyle = "#38bdf8"; ctx.fillRect(x, y, 16, 16);
            ctx.fillStyle = "#bae6fd"; ctx.fillRect(x + 2, y + 2, 5, 12);
          }
        }
      }),
      helipad: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#475569";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 7;
        ctx.beginPath(); ctx.arc(w / 2, h / 2, 46, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = "#f8fafc";
        ctx.font = "900 58px sans-serif";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("H", w / 2, h / 2 + 3);
      }),
      resFacade: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#e7d8c5";
        ctx.fillRect(0, 0, w, h);
        for (let r = 0; r < 4; r++) {
          ctx.fillStyle = "#d4bfa6"; ctx.fillRect(0, r * 32 + 26, w, 4);
          for (let c = 0; c < 4; c++) {
            ctx.fillStyle = "#334155"; ctx.fillRect(c * 32 + 6, r * 32 + 6, 20, 18);
            ctx.fillStyle = (r + c) % 3 === 0 ? "#fde68a" : "#64748b";
            ctx.fillRect(c * 32 + 8, r * 32 + 8, 16, 14);
          }
        }
      }),
      cbdGlass: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#1e3a5f";
        ctx.fillRect(0, 0, w, h);
        for (let r = 0; r < 6; r++) {
          ctx.fillStyle = "#0f172a"; ctx.fillRect(0, r * 22, w, 4);
          for (let c = 0; c < 4; c++) {
            ctx.fillStyle = (r + c) % 2 === 0 ? "#38bdf8" : "#0ea5e9";
            ctx.fillRect(c * 32 + 4, r * 22 + 5, 24, 15);
          }
        }
      }),
      factoryWall: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#94a3b8";
        ctx.fillRect(0, 0, w, h);
        for (let x = 0; x < w; x += 8) {
          ctx.fillStyle = x % 16 === 0 ? "#7c8ea3" : "#a3b3c6";
          ctx.fillRect(x, 0, 4, h);
        }
        ctx.fillStyle = "#1e293b"; ctx.fillRect(0, 22, w, 24);
        for (let x = 6; x < w; x += 20) {
          ctx.fillStyle = "#93c5fd"; ctx.fillRect(x, 26, 14, 16);
        }
        ctx.fillStyle = "#f59e0b"; ctx.fillRect(0, h - 14, w, 14);
        ctx.fillStyle = "#0f172a";
        for (let x = -16; x < w + 16; x += 20) {
          ctx.beginPath();
          ctx.moveTo(x, h); ctx.lineTo(x + 10, h); ctx.lineTo(x + 18, h - 14); ctx.lineTo(x + 8, h - 14);
          ctx.closePath(); ctx.fill();
        }
      }),
      damConcrete: mk(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#94a3b8";
        ctx.fillRect(0, 0, w, h);
        for (let x = 0; x < w; x += 32) {
          ctx.fillStyle = "rgba(15,23,42,0.22)";
          ctx.fillRect(x, 0, 3, h);
        }
        for (let y = 0; y < h; y += 24) {
          ctx.fillStyle = "rgba(255,255,255,0.1)";
          ctx.fillRect(0, y, w, 2);
        }
      }),
    };
    return this._pbrTex;
  }

  _addPbrPart(parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, withSeam = true) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, rz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    if (withSeam && this._seamLineMat) {
      const edges = new THREE.EdgesGeometry(geo, 28);
      mesh.add(new THREE.LineSegments(edges, this._seamLineMat));
    }
    return mesh;
  }

  _addBridgeBetween(parent, fromVec3, toVec3, thickness, mat, yLift = 0.25) {
    const p1 = fromVec3.clone().add(new THREE.Vector3(0, yLift, 0));
    const p2 = toVec3.clone().add(new THREE.Vector3(0, yLift, 0));
    const dir = p2.clone().sub(p1);
    const len = dir.length();
    if (len < 0.05) return;
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(thickness, thickness, len, 8), mat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.castShadow = true;
    parent.add(mesh);
  }

  _rebuildBuildings3D() {
    this._clearGroup(this.buildingsGroup);
    this.nodeGroups = {};
    if (!this.state) return;

    const firstInit = this._knownNodeIds.size === 0;
    const curIds = new Set();
    const curLevels = {};
    for (const node of this.state.nodes) {
      curIds.add(node.id);
      curLevels[node.id] = node.level || 1;
      const grp = this._createBuildingMeshGroup(node);
      const prevLv = this._prevNodeLevels[node.id] || 0;
      const nowLv = node.level || 1;

      if (!firstInit && !this._knownNodeIds.has(node.id)) {
        // 新建建筑弹性弹出动效 + 施工冲击圈
        grp.userData.popT = 0.001;
        grp.scale.set(0.05, 0.05, 0.05);
        this._spawnShockwave(grp.position.clone().add(new THREE.Vector3(0, 0.12, 0)), 0x22d3ee, 1.9);
      } else if (!firstInit && prevLv === 1 && nowLv >= 2) {
        // Lv.1 -> Lv.2 升级落成动效：跨格扩建二期建筑弹性弹出 + 金青双冲击波！
        if (grp.userData.phase2Grp && grp.userData.phase2WorldPos) {
          grp.userData.phase2PopT = 0.001;
          grp.userData.phase2Grp.scale.set(0.05, 0.05, 0.05);
          this._spawnShockwave(grp.userData.phase2WorldPos.clone().add(new THREE.Vector3(0, 0.14, 0)), 0xfbbf24, 2.4);
          this._spawnShockwave(grp.userData.phase2WorldPos.clone().add(new THREE.Vector3(0, 0.14, 0)), 0x22d3ee, 1.5);
        } else {
          grp.userData.popT = 0.001;
          grp.scale.set(0.65, 0.65, 0.65);
          this._spawnShockwave(grp.position.clone().add(new THREE.Vector3(0, 0.14, 0)), 0xfbbf24, 2.2);
        }
      }

      this.buildingsGroup.add(grp);
      this.nodeGroups[node.id] = grp;
    }
    this._knownNodeIds = curIds;
    this._prevNodeLevels = curLevels;
  }

  _createBuildingMeshGroup(node) {
    const tex = this._ensureStyleAPbrKit();
    const grp = new THREE.Group();
    const tile = this.state.tiles[node.y][node.x];
    const baseElev = this._sampleFineElevM(node.x + 0.5, node.y + 0.5);
    const pos = this.gridToWorld(node.x + 0.5, node.y + 0.5, tile.is_river ? tile.elevation_m - 2 : baseElev, 0);
    grp.position.copy(pos);
    grp.userData = { nodeId: node.id, btype: node.btype };

    const isLv2 = (node.level || 1) >= 2;
    const addP = (parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, seam = true) =>
      this._addPbrPart(parent, geo, mat, x, y, z, rx, ry, rz, seam);
    const stdMat = (color, opts = {}) =>
      new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.66, metalness: 0.22 }, opts));

    // 主格实景混凝土地坪基座（河道建筑除外）
    const addConcretePad = (parent) => {
      addP(parent, new THREE.BoxGeometry(0.86, 0.16, 0.86), stdMat(0x7c8ea3, { map: tex.concretePad, roughness: 0.9, metalness: 0.05 }), 0, -0.02, 0, 0, 0, 0, false);
      addP(parent, new THREE.BoxGeometry(0.90, 0.08, 0.90), stdMat(0x475569, { roughness: 0.95, metalness: 0.04 }), 0, -0.06, 0, 0, 0, 0, false);
    };
    const addFence = (parent, half = 0.40) => {
      const fm = stdMat(0x94a3b8, { roughness: 0.5, metalness: 0.5 });
      [[-half, -half], [half, -half], [half, half], [-half, half]].forEach(([px, pz]) => {
        addP(parent, new THREE.BoxGeometry(0.025, 0.10, 0.025), fm, px, 0.10, pz, 0, 0, 0, false);
      });
      addP(parent, new THREE.BoxGeometry(half * 2, 0.015, 0.015), fm, 0, 0.13, -half, 0, 0, 0, false);
      addP(parent, new THREE.BoxGeometry(half * 2, 0.015, 0.015), fm, 0, 0.13, half, 0, 0, 0, false);
      addP(parent, new THREE.BoxGeometry(0.015, 0.015, half * 2), fm, -half, 0.13, 0, 0, 0, 0, false);
      addP(parent, new THREE.BoxGeometry(0.015, 0.015, half * 2), fm, half, 0.13, 0, 0, 0, 0, false);
    };
    const addMiniTree = (parent, tx, tz, sc = 1.0) => {
      addP(parent, new THREE.CylinderGeometry(0.018 * sc, 0.024 * sc, 0.08 * sc, 6), stdMat(0x78350f, { roughness: 0.9 }), tx, 0.09 * sc, tz, 0, 0, 0, false);
      addP(parent, new THREE.ConeGeometry(0.065 * sc, 0.18 * sc, 6), stdMat(0x15803d, { roughness: 0.85 }), tx, 0.19 * sc, tz, 0, 0, 0, false);
    };

    if (!tile.is_river) addConcretePad(grp);

    // 准备 Lv.2 跨格扩建容器（若存在 extra_tiles）
    let phase2Grp = null;
    let phase2Offset = null;
    if (isLv2 && node.extra_tiles && node.extra_tiles.length > 0) {
      const et = node.extra_tiles[0];
      const eTile = this.state.tiles[et.y] && this.state.tiles[et.y][et.x];
      if (eTile) {
        const eElev = this._sampleFineElevM(et.x + 0.5, et.y + 0.5);
        const ePos = this.gridToWorld(et.x + 0.5, et.y + 0.5, eTile.is_river ? eTile.elevation_m - 2 : eElev, 0);
        phase2Offset = ePos.clone().sub(pos);
        phase2Grp = new THREE.Group();
        phase2Grp.position.copy(phase2Offset);
        if (!eTile.is_river) addConcretePad(phase2Grp);
        grp.add(phase2Grp);
        grp.userData.phase2Grp = phase2Grp;
        grp.userData.phase2WorldPos = ePos;

        // 副格隐形碰撞盒，点二期建筑也能直接选中整座电站！
        const hitBox2 = new THREE.Mesh(new THREE.BoxGeometry(0.86, 1.25, 0.86), new THREE.MeshBasicMaterial({ visible: false }));
        hitBox2.position.y = 0.55;
        hitBox2.userData = { nodeId: node.id, gx: node.x, gy: node.y };
        phase2Grp.add(hitBox2);
        grp.userData.hitBox2 = hitBox2;
      }
    }

    // Lv.2 金色角标微光环
    if (isLv2) {
      const lvRing = new THREE.Mesh(this._sharedRingGeo, new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide }));
      lvRing.scale.set(1.55, 1.55, 1.55);
      lvRing.position.y = 0.065;
      grp.add(lvRing);
    }

    // 电压越限 / 选中状态动态光环
    const statusRing = new THREE.Mesh(
      this._sharedRingGeo,
      new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.0, side: THREE.DoubleSide })
    );
    statusRing.scale.set(1.75, 1.75, 1.75);
    statusRing.position.y = 0.075;
    grp.add(statusRing);
    grp.userData.statusRing = statusRing;

    const bt = node.btype;

    // ------------------------------------------------------------------
    // 1. 光伏电站 (PV): 晶硅深蓝光伏阵列 + 逆变器舱；Lv.2 跨格扩建二期双面方阵
    // ------------------------------------------------------------------
    if (bt === "pv") {
      const panelMat = stdMat(0x2563eb, { map: tex.solarGrid, emissive: 0x0ea5e9, emissiveIntensity: 0.16, roughness: 0.22, metalness: 0.55 });
      const rackMat = stdMat(0x94a3b8, { metalness: 0.6, roughness: 0.4 });
      const invMat = stdMat(0xe2e8f0, { map: tex.corrugated, roughness: 0.55 });
      grp.userData.pvMat = panelMat;

      const buildPvField = (target, withInverter) => {
        [-0.25, 0, 0.25].forEach((oz) => {
          addP(target, new THREE.BoxGeometry(0.68, 0.07, 0.04), rackMat, -0.04, 0.10, oz, 0, 0, 0, false);
          addP(target, new THREE.BoxGeometry(0.70, 0.028, 0.20), panelMat, -0.04, 0.17, oz, 0.42, 0, 0, true);
        });
        if (withInverter) {
          addP(target, new THREE.BoxGeometry(0.14, 0.16, 0.24), invMat, 0.34, 0.14, 0.22);
        }
      };
      buildPvField(grp, true);
      if (phase2Grp && phase2Offset) {
        buildPvField(phase2Grp, false);
        // 二期汇流箱 + 直流电缆桥架
        addP(phase2Grp, new THREE.BoxGeometry(0.16, 0.18, 0.22), invMat, 0.32, 0.15, -0.22);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0), phase2Offset, 0.025, rackMat, 0.12);
      }
    }

    // ------------------------------------------------------------------
    // 2. 风力发电 (Wind): 锥形钢塔 + 红白航空条纹 + 机舱 + 3 桨叶（Lv.2 原地立式超高大叶轮！）
    // ------------------------------------------------------------------
    else if (bt === "wind") {
      const sc = isLv2 ? 1.28 : 1.0;
      const towerH = 1.12 * sc;
      const tMat = stdMat(0xf8fafc, { roughness: 0.38, metalness: 0.25 });
      const redMat = stdMat(0xdc2626, { roughness: 0.45 });
      addP(grp, new THREE.CylinderGeometry(0.036 * sc, 0.078 * sc, towerH, 12), tMat, 0, 0.06 + towerH / 2, 0, 0, 0, 0, false);
      // 塔筒航空警示红圈
      addP(grp, new THREE.CylinderGeometry(0.052 * sc, 0.058 * sc, 0.10 * sc, 12), redMat, 0, 0.06 + towerH * 0.65, 0, 0, 0, 0, false);
      // 底部变压器箱
      addP(grp, new THREE.BoxGeometry(0.18, 0.16, 0.16), stdMat(0x64748b), 0.22, 0.14, 0.14);
      // 流线机舱
      const hubY = 0.06 + towerH;
      addP(grp, new THREE.BoxGeometry(0.14 * sc, 0.11 * sc, 0.26 * sc), stdMat(0xe2e8f0, { roughness: 0.35 }), 0, hubY, 0.03);

      const rotor = new THREE.Group();
      rotor.position.set(0, hubY, 0.16 * sc);
      addP(rotor, new THREE.ConeGeometry(0.05 * sc, 0.10 * sc, 10), tMat, 0, 0, 0.04, Math.PI / 2, 0, 0, false);
      const bladeMat = stdMat(0xf1f5f9, { roughness: 0.28 });
      const bladeLen = 0.56 * sc;
      for (let i = 0; i < 3; i++) {
        const bHolder = new THREE.Group();
        bHolder.rotation.z = (i * Math.PI * 2) / 3;
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.042 * sc, bladeLen, 0.015), bladeMat);
        blade.position.y = bladeLen * 0.5;
        blade.castShadow = true;
        const tip = new THREE.Mesh(new THREE.BoxGeometry(0.036 * sc, bladeLen * 0.18, 0.016), redMat);
        tip.position.y = bladeLen * 0.90;
        bHolder.add(blade, tip);
        rotor.add(bHolder);
      }
      const beacon = new THREE.Mesh(this._sharedSphereGeo, new THREE.MeshBasicMaterial({ color: 0xef4444 }));
      beacon.scale.set(0.36, 0.36, 0.36);
      beacon.position.set(0, hubY + 0.08 * sc, -0.02);
      grp.userData.rotor = rotor;
      grp.userData.beacon = beacon;
      grp.add(rotor, beacon);
    }

    // ------------------------------------------------------------------
    // 3. 调节水电站 (Hydro): 纹理混凝土重力坝 + 泄洪弧门 + 坝后厂房；Lv.2 沿河扩建副坝双机组
    // ------------------------------------------------------------------
    else if (bt === "hydro") {
      const damMat = stdMat(0xcbd5e1, { map: tex.damConcrete, roughness: 0.85, metalness: 0.08 });
      const gateMat = stdMat(0x334155, { metalness: 0.65, roughness: 0.38 });
      const houseMat = stdMat(0xe2e8f0, { map: tex.corrugated, roughness: 0.55 });
      const waterMat = stdMat(0x38bdf8, { emissive: 0x0284c7, emissiveIntensity: 0.28, transparent: true, opacity: 0.85, roughness: 0.14 });

      // 主坝体 + 3 孔弧形泄洪闸门 + 坝顶道路
      addP(grp, new THREE.BoxGeometry(0.90, 0.48, 0.34), damMat, 0, 0.22, 0.04);
      addP(grp, new THREE.BoxGeometry(0.94, 0.06, 0.38), stdMat(0x64748b), 0, 0.48, 0.04);
      [-0.24, 0, 0.24].forEach((gx) => {
        addP(grp, new THREE.BoxGeometry(0.14, 0.24, 0.05), gateMat, gx, 0.20, 0.22, 0, 0, 0, false);
      });
      // 坝后水轮机厂房
      addP(grp, new THREE.BoxGeometry(0.46, 0.26, 0.24), houseMat, -0.18, 0.14, 0.32);
      // 上游调节水库动态液面
      const resPool = new THREE.Mesh(new THREE.BoxGeometry(0.80, 0.42, 0.40), waterMat);
      resPool.position.set(0, 0.20, -0.32);
      grp.userData.resPool = resPool;
      grp.userData.waterMat = waterMat;
      grp.add(resPool);

      if (phase2Grp && phase2Offset) {
        // Lv.2 沿河道扩建二期副坝与第二发电厂房！
        addP(phase2Grp, new THREE.BoxGeometry(0.84, 0.52, 0.32), damMat, 0, 0.24, 0.02);
        addP(phase2Grp, new THREE.BoxGeometry(0.56, 0.30, 0.30), houseMat, 0, 0.16, 0.28);
        addP(phase2Grp, new THREE.BoxGeometry(0.58, 0.05, 0.32), stdMat(0x0284c7), 0, 0.33, 0.28, 0, 0, 0, false);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0.04), phase2Offset, 0.05, stdMat(0x64748b), 0.46);
      }
    }

    // ------------------------------------------------------------------
    // 4. 抽水蓄能 (Pumped Hydro): 下库厂房 + 倾斜压力钢管 + 圆形上水库；Lv.2 跨格扩建双压力钢管与副库
    // ------------------------------------------------------------------
    else if (bt === "pumped_hydro") {
      const houseMat = stdMat(0x475569, { map: tex.corrugated, roughness: 0.55 });
      const pipeMat = stdMat(0xcbd5e1, { metalness: 0.72, roughness: 0.28 });
      const rimMat = stdMat(0x94a3b8, { map: tex.damConcrete, roughness: 0.8 });
      const upMat = stdMat(0x2dd4bf, { emissive: 0x0d9488, emissiveIntensity: 0.32, transparent: true, opacity: 0.88, roughness: 0.16 });

      addP(grp, new THREE.BoxGeometry(0.76, 0.28, 0.54), houseMat, 0.06, 0.15, 0.12);
      addP(grp, new THREE.CylinderGeometry(0.32, 0.34, 0.16, 16), rimMat, -0.10, 0.38, -0.14);
      const upperTank = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.48, 16), upMat);
      upperTank.position.set(-0.10, 0.36, -0.14);
      // 倾斜压力引水钢管
      addP(grp, new THREE.CylinderGeometry(0.042, 0.042, 0.54, 10), pipeMat, 0.16, 0.34, 0.10, 0, 0, -0.48, false);
      addP(grp, new THREE.CylinderGeometry(0.042, 0.042, 0.54, 10), pipeMat, 0.24, 0.34, 0.02, 0, 0, -0.48, false);
      grp.userData.resPool = upperTank;
      grp.userData.waterMat = upMat;
      grp.add(upperTank);

      if (phase2Grp && phase2Offset) {
        // Lv.2 跨格扩建：二期高位调压蓄水池 + 跨格高压引水钢管道！
        addP(phase2Grp, new THREE.CylinderGeometry(0.36, 0.40, 0.26, 18), rimMat, 0, 0.18, 0);
        addP(phase2Grp, new THREE.CylinderGeometry(0.30, 0.30, 0.28, 18), upMat, 0, 0.22, 0, 0, 0, 0, false);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0), phase2Offset, 0.045, pipeMat, 0.30);
      }
    }

    // ------------------------------------------------------------------
    // 5. 燃气电厂 (GT): 波纹主厂房 + 余热锅炉 + 双红白航空警示烟囱；Lv.2 跨格扩建标志性双曲冷却塔！
    // ------------------------------------------------------------------
    else if (bt === "gt") {
      const hallMat = stdMat(0xe2e8f0, { map: tex.corrugated, roughness: 0.54, metalness: 0.32 });
      const accentMat = stdMat(0xea580c, { roughness: 0.45 });
      const hrsgMat = stdMat(0x64748b, { metalness: 0.55, roughness: 0.45 });
      const stackMat = stdMat(0xffffff, { map: tex.chimneyStripe, roughness: 0.58 });
      const glowMat = stdMat(0xf97316, { emissive: 0xea580c, emissiveIntensity: 0.65 });

      addP(grp, new THREE.BoxGeometry(0.62, 0.28, 0.38), hallMat, -0.05, 0.20, 0.16);
      addP(grp, new THREE.BoxGeometry(0.64, 0.045, 0.40), accentMat, -0.05, 0.31, 0.16, 0, 0, 0, false);
      addP(grp, new THREE.BoxGeometry(0.42, 0.07, 0.14), hrsgMat, -0.05, 0.37, 0.16);
      addP(grp, new THREE.BoxGeometry(0.18, 0.20, 0.26), hrsgMat, 0.30, 0.16, 0.16);
      addP(grp, new THREE.BoxGeometry(0.46, 0.32, 0.24), hrsgMat, -0.10, 0.22, -0.18);

      [-0.20, 0.04].forEach((sx) => {
        addP(grp, new THREE.CylinderGeometry(0.046, 0.068, 0.78, 12), stackMat, sx, 0.52, -0.24, 0, 0, 0, false);
        addP(grp, new THREE.CylinderGeometry(0.042, 0.042, 0.04, 10), glowMat, sx, 0.92, -0.24, 0, 0, 0, false);
      });
      grp.userData.gtGlowMat = glowMat;

      if (phase2Grp && phase2Offset) {
        // Lv.2 跨格扩建：标志性双曲自然通风冷却塔 + 二期余热蒸汽连廊管道！
        const ctMat = stdMat(0xcbd5e1, { map: tex.damConcrete, roughness: 0.72 });
        addP(phase2Grp, new THREE.CylinderGeometry(0.20, 0.32, 0.46, 18), ctMat, 0.06, 0.29, -0.04);
        addP(phase2Grp, new THREE.CylinderGeometry(0.26, 0.20, 0.34, 18), ctMat, 0.06, 0.69, -0.04);
        addP(phase2Grp, new THREE.TorusGeometry(0.26, 0.02, 8, 18), accentMat, 0.06, 0.86, -0.04, Math.PI / 2, 0, 0, false);
        addP(phase2Grp, new THREE.BoxGeometry(0.24, 0.22, 0.42), hallMat, -0.26, 0.17, 0.10);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0), phase2Offset, 0.036, stdMat(0x94a3b8, { metalness: 0.6 }), 0.34);
      }
    }

    // ------------------------------------------------------------------
    // 6. 电化学储能站 (BESS): 3 列波纹集装箱电池舱 + PCS 舱 + 发光 SOC 条；Lv.2 跨格扩建二期方阵！
    // ------------------------------------------------------------------
    else if (bt === "bess") {
      addFence(grp, 0.40);
      const boxMat = stdMat(0xf8fafc, { map: tex.corrugated, roughness: 0.5, metalness: 0.32 });
      const trimMat = stdMat(0x059669, { roughness: 0.4 });
      const hvacMat = stdMat(0x94a3b8, { roughness: 0.55 });
      const socMat = stdMat(0x34d399, { emissive: 0x10b981, emissiveIntensity: 0.75 });

      const buildBessBay = (target, withPcs) => {
        [-0.22, 0, 0.22].forEach((cz) => {
          addP(target, new THREE.BoxGeometry(0.48, 0.20, 0.16), boxMat, -0.10, 0.16, cz);
          addP(target, new THREE.BoxGeometry(0.50, 0.025, 0.17), trimMat, -0.10, 0.26, cz, 0, 0, 0, false);
          addP(target, new THREE.BoxGeometry(0.06, 0.14, 0.12), hvacMat, -0.36, 0.16, cz, 0, 0, 0, false);
          addP(target, new THREE.BoxGeometry(0.32, 0.035, 0.02), socMat, -0.09, 0.16, cz + 0.085, 0, 0, 0, false);
        });
        if (withPcs) {
          addP(target, new THREE.BoxGeometry(0.20, 0.26, 0.56), stdMat(0x475569), 0.26, 0.19, 0);
        }
      };

      buildBessBay(grp, true);
      // 保留动态 SOC 电量核心柱（镶嵌在 PCS 舱侧面的实时电量条）
      const core = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.44, 0.44), socMat);
      core.position.set(0.37, 0.26, 0);
      grp.add(core);
      grp.userData.bessCore = core;
      grp.userData.bessMat = socMat;

      if (phase2Grp && phase2Offset) {
        addFence(phase2Grp, 0.40);
        buildBessBay(phase2Grp, true);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0), phase2Offset, 0.03, hvacMat, 0.22);
      }
    }

    // ------------------------------------------------------------------
    // 7. 并联电容器 (Capacitor): 蓝白户外电容塔架 + 3 档青色指示灯（Lv.2 原地双层叠架！）
    // ------------------------------------------------------------------
    else if (bt === "capacitor") {
      addFence(grp, 0.40);
      const frameMat = stdMat(0xcbd5e1, { metalness: 0.65, roughness: 0.4 });
      const porcMat = stdMat(0xf8fafc, { roughness: 0.25 });
      const stages = [];
      const tiers = isLv2 ? 2 : 1;

      [-0.22, 0, 0.22].forEach((ox) => {
        const mat = stdMat(0x38bdf8, { emissive: 0x0284c7, emissiveIntensity: 0.55, roughness: 0.32, metalness: 0.4 });
        const bayGrp = new THREE.Group();
        bayGrp.position.set(ox, 0.08, 0);
        for (let t = 0; t < tiers; t++) {
          const by = 0.11 + t * 0.20;
          addP(bayGrp, new THREE.BoxGeometry(0.16, 0.025, 0.52), frameMat, 0, by - 0.08, 0, 0, 0, 0, false);
          [-0.14, 0.14].forEach((oz) => {
            addP(bayGrp, new THREE.BoxGeometry(0.13, 0.14, 0.20), mat, 0, by, oz);
            addP(bayGrp, new THREE.CylinderGeometry(0.012, 0.015, 0.06, 6), porcMat, 0, by + 0.09, oz - 0.04, 0, 0, 0, false);
            addP(bayGrp, new THREE.CylinderGeometry(0.012, 0.015, 0.06, 6), porcMat, 0, by + 0.09, oz + 0.04, 0, 0, 0, false);
          });
        }
        stages.push({ mesh: bayGrp, mat, isReac: false });
        grp.add(bayGrp);
      });
      grp.userData.tapStages = stages;
    }

    // ------------------------------------------------------------------
    // 8. 并联电抗器 (Reactor): 三柱竖立干式空心线圈 + 星形铝臂（Lv.2 原地高架声学隔栅！）
    // ------------------------------------------------------------------
    else if (bt === "reactor") {
      addFence(grp, 0.40);
      const porcMat = stdMat(0xf8fafc, { roughness: 0.24 });
      const alumMat = stdMat(0xe2e8f0, { metalness: 0.72, roughness: 0.3 });
      const pedH = isLv2 ? 0.20 : 0.13;
      const coilH = isLv2 ? 0.36 : 0.27;
      const coilR = isLv2 ? 0.10 : 0.088;
      const stages = [];

      [-0.24, 0, 0.24].forEach((cx) => {
        const mat = stdMat(0xd97706, { map: tex.coilWrap, emissive: 0x9333ea, emissiveIntensity: 0.35, roughness: 0.42, metalness: 0.45 });
        const colGrp = new THREE.Group();
        colGrp.position.set(cx, 0.08, 0);
        // 3 根白色支柱瓷瓶
        for (let a = 0; a < 3; a++) {
          const ang = (a / 3) * Math.PI * 2;
          addP(colGrp, new THREE.CylinderGeometry(0.014, 0.018, pedH, 6), porcMat, Math.cos(ang) * 0.058, pedH / 2, Math.sin(ang) * 0.058, 0, 0, 0, false);
        }
        const cy = pedH + coilH / 2;
        addP(colGrp, new THREE.CylinderGeometry(coilR, coilR, coilH, 14), mat, 0, cy, 0, 0, 0, 0, false);
        // 铝制绕组箍环与顶部星臂
        [0.25, 0.55, 0.85].forEach((fr) => {
          addP(colGrp, new THREE.TorusGeometry(coilR + 0.005, 0.008, 6, 14), alumMat, 0, pedH + coilH * fr, 0, Math.PI / 2, 0, 0, false);
        });
        const topY = pedH + coilH + 0.015;
        addP(colGrp, new THREE.BoxGeometry(coilR * 2.2, 0.018, 0.022), alumMat, 0, topY, 0, 0, 0, 0, false);
        addP(colGrp, new THREE.BoxGeometry(coilR * 2.2, 0.018, 0.022), alumMat, 0, topY, 0, 0, Math.PI / 3, 0, false);
        addP(colGrp, new THREE.BoxGeometry(coilR * 2.2, 0.018, 0.022), alumMat, 0, topY, 0, 0, -Math.PI / 3, 0, false);
        stages.push({ mesh: colGrp, mat, isReac: true });
        grp.add(colGrp);
      });
      if (isLv2) {
        const gh = pedH + coilH + 0.14;
        addP(grp, new THREE.BoxGeometry(0.72, 0.025, 0.03), alumMat, 0, 0.08 + gh, -0.22);
        [-0.34, 0.34].forEach((px) => addP(grp, new THREE.BoxGeometry(0.028, gh, 0.028), alumMat, px, 0.08 + gh / 2, -0.22));
      }
      grp.userData.tapStages = stages;
    }

    // ------------------------------------------------------------------
    // 9. 变电站枢纽 (Substation): 龙门构架 + 悬式瓷瓶 + 散热片主变 + 继保室；Lv.2 跨格扩建双主变 + 铜母线桥！
    // ------------------------------------------------------------------
    else if (bt === "substation") {
      addFence(grp, 0.40);
      const steelMat = stdMat(0xb0bec5, { metalness: 0.65, roughness: 0.35 });
      const txMat = stdMat(0x52657a, { metalness: 0.55, roughness: 0.44 });
      const finMat = stdMat(0x334155, { metalness: 0.6, roughness: 0.4 });
      const porcMat = stdMat(0xf8fafc, { roughness: 0.24 });
      const copperMat = stdMat(0xd97706, { metalness: 0.78, roughness: 0.28 });
      const houseMat = stdMat(0xdbeafe, { roughness: 0.72 });

      const buildGantry = (target, gz) => {
        [-0.30, 0, 0.30].forEach((gx) => addP(target, new THREE.BoxGeometry(0.035, 0.50, 0.035), steelMat, gx, 0.31, gz));
        addP(target, new THREE.BoxGeometry(0.68, 0.035, 0.04), steelMat, 0, 0.55, gz);
        [-0.30, 0.30].forEach((gx) => addP(target, new THREE.CylinderGeometry(0.005, 0.012, 0.14, 6), steelMat, gx, 0.63, gz, 0, 0, 0, false));
        [-0.18, 0.18].forEach((ix) => addP(target, new THREE.CylinderGeometry(0.018, 0.018, 0.09, 8), porcMat, ix, 0.49, gz, 0, 0, 0, false));
      };
      const buildMainTx = (target, tx, tz) => {
        addP(target, new THREE.BoxGeometry(0.30, 0.26, 0.22), txMat, tx, 0.19, tz);
        for (let k = -2; k <= 2; k++) {
          addP(target, new THREE.BoxGeometry(0.018, 0.20, 0.27), finMat, tx + k * 0.055, 0.18, tz, 0, 0, 0, false);
        }
        addP(target, new THREE.CylinderGeometry(0.042, 0.042, 0.22, 10), txMat, tx, 0.37, tz - 0.04, 0, 0, Math.PI / 2, false);
        [-0.08, 0, 0.08].forEach((bx) => {
          addP(target, new THREE.CylinderGeometry(0.013, 0.018, 0.14, 6), porcMat, tx + bx, 0.38, tz + 0.05, 0.24, 0, 0, false);
          addP(target, new THREE.SphereGeometry(0.016, 6, 6), copperMat, tx + bx, 0.45, tz + 0.07, 0, 0, 0, false);
        });
      };

      buildGantry(grp, -0.24);
      buildMainTx(grp, -0.14, 0.14);
      // 继保控制室
      addP(grp, new THREE.BoxGeometry(0.28, 0.22, 0.28), houseMat, 0.23, 0.17, 0.16);
      addP(grp, new THREE.BoxGeometry(0.30, 0.03, 0.30), stdMat(0x475569), 0.23, 0.29, 0.16);

      if (phase2Grp && phase2Offset) {
        // Lv.2 跨格扩建：二期主变站场 + 第二门型构架 + 跨格架空铜母线桥！
        addFence(phase2Grp, 0.40);
        buildGantry(phase2Grp, -0.20);
        buildMainTx(phase2Grp, -0.16, 0.16);
        buildMainTx(phase2Grp, 0.18, 0.16);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0), phase2Offset, 0.022, copperMat, 0.50);
        this._addBridgeBetween(grp, new THREE.Vector3(0, 0, 0.12), phase2Offset.clone().add(new THREE.Vector3(0, 0, 0.12)), 0.022, copperMat, 0.50);
      }
    }

    // ------------------------------------------------------------------
    // 10~13. 城市负荷建筑群（CBD 双子塔 / 市第一医院红十字停机坪 / 居民小区 / 工业区工厂）
    // ------------------------------------------------------------------
    else {
      const winMat = stdMat(bt === "commercial" ? 0x38bdf8 : bt === "hospital" ? 0xbae6fd : 0xfef08a, {
        emissive: bt === "commercial" ? 0x38bdf8 : bt === "hospital" ? 0x38bdf8 : 0xfbbf24,
        emissiveIntensity: 0.26,
        roughness: 0.22,
      });
      grp.userData.winMat = winMat;

      if (bt === "commercial") {
        // CBD 玻璃幕墙摩天双子塔 + 商业裙楼 + 屋顶通讯塔尖
        const cbdMat = stdMat(0xffffff, { map: tex.cbdGlass, roughness: 0.28, metalness: 0.55 });
        const trimMat = stdMat(0x334155, { metalness: 0.6 });
        addP(grp, new THREE.BoxGeometry(0.76, 0.18, 0.72), trimMat, 0, 0.15, 0);
        addP(grp, new THREE.BoxGeometry(0.34, 1.05, 0.34), cbdMat, -0.15, 0.58, -0.12);
        addP(grp, new THREE.BoxGeometry(0.28, 0.78, 0.28), cbdMat, 0.18, 0.45, 0.15);
        // 玻璃幕墙夜间发光环带
        [0.42, 0.72, 0.96].forEach((fy) => {
          addP(grp, new THREE.BoxGeometry(0.35, 0.045, 0.35), winMat, -0.15, fy, -0.12, 0, 0, 0, false);
        });
        [0.38, 0.64].forEach((fy) => {
          addP(grp, new THREE.BoxGeometry(0.29, 0.045, 0.29), winMat, 0.18, fy, 0.15, 0, 0, 0, false);
        });
        addP(grp, new THREE.CylinderGeometry(0.008, 0.02, 0.26, 6), stdMat(0xe2e8f0, { metalness: 0.8 }), -0.15, 1.24, -0.12, 0, 0, 0, false);
      } else if (bt === "hospital") {
        // 市第一医院：洁白住院楼 + 急诊雨棚 + 鲜红立体十字 + 屋顶 H 停机坪 + 庭院树
        const wallMat = stdMat(0xffffff, { map: tex.hospitalWin, roughness: 0.55 });
        const roofMat = stdMat(0xcbd5e1, { roughness: 0.78 });
        const crossMat = stdMat(0xef4444, { emissive: 0xdc2626, emissiveIntensity: 0.72, roughness: 0.35 });
        grp.userData.crossMat = crossMat;

        addP(grp, new THREE.BoxGeometry(0.68, 0.54, 0.38), wallMat, 0, 0.33, -0.12);
        addP(grp, new THREE.BoxGeometry(0.71, 0.04, 0.41), roofMat, 0, 0.62, -0.12);
        // 急诊裙楼 + 入口蓝棚 + 发光大门
        addP(grp, new THREE.BoxGeometry(0.46, 0.26, 0.30), wallMat, -0.10, 0.19, 0.20);
        addP(grp, new THREE.BoxGeometry(0.24, 0.035, 0.14), stdMat(0x38bdf8), -0.10, 0.24, 0.38);
        addP(grp, new THREE.BoxGeometry(0.18, 0.14, 0.02), winMat, -0.10, 0.14, 0.36, 0, 0, 0, false);
        addMiniTree(grp, 0.28, 0.26, 0.9);
        // 屋顶停机坪 H + 屋顶/正面双红十字
        addP(grp, new THREE.CylinderGeometry(0.14, 0.145, 0.025, 16), stdMat(0xffffff, { map: tex.helipad, roughness: 0.7 }), -0.17, 0.65, -0.12, 0, 0, 0, false);
        addP(grp, new THREE.BoxGeometry(0.16, 0.035, 0.055), crossMat, 0.16, 0.66, -0.12, 0, 0, 0, false);
        addP(grp, new THREE.BoxGeometry(0.055, 0.035, 0.16), crossMat, 0.16, 0.66, -0.12, 0, 0, 0, false);
        addP(grp, new THREE.BoxGeometry(0.15, 0.048, 0.03), crossMat, 0, 0.48, 0.08, 0, 0, 0, false);
        addP(grp, new THREE.BoxGeometry(0.048, 0.15, 0.03), crossMat, 0, 0.48, 0.08, 0, 0, 0, false);
      } else if (bt === "factory") {
        // 工业区工厂：经典锯齿形采光厂房 + 储料罐 + 警示烟囱
        const wallMat = stdMat(0xffffff, { map: tex.factoryWall, roughness: 0.65, metalness: 0.25 });
        const roofMat = stdMat(0x64748b, { roughness: 0.65 });
        const siloMat = stdMat(0xcbd5e1, { metalness: 0.6, roughness: 0.36 });
        [-0.22, 0.06].forEach((bx) => {
          addP(grp, new THREE.BoxGeometry(0.26, 0.26, 0.54), wallMat, bx, 0.19, 0.08);
          addP(grp, new THREE.BoxGeometry(0.28, 0.025, 0.55), roofMat, bx - 0.01, 0.37, 0.08, 0, 0, 0.44);
          addP(grp, new THREE.BoxGeometry(0.02, 0.11, 0.52), winMat, bx + 0.12, 0.37, 0.08, 0, 0, 0, false);
        });
        [[0.30, -0.16], [0.30, 0.10]].forEach(([sx, sz]) => {
          addP(grp, new THREE.CylinderGeometry(0.09, 0.09, 0.38, 12), siloMat, sx, 0.25, sz);
          addP(grp, new THREE.ConeGeometry(0.095, 0.08, 12), stdMat(0x475569), sx, 0.48, sz, 0, 0, 0, false);
        });
        addP(grp, new THREE.CylinderGeometry(0.036, 0.052, 0.62, 10), stdMat(0x78716c), -0.32, 0.37, -0.28, 0, 0, 0, false);
        addP(grp, new THREE.CylinderGeometry(0.04, 0.044, 0.08, 10), stdMat(0xf59e0b), -0.32, 0.60, -0.28, 0, 0, 0, false);
      } else {
        // 居民小区：错落多栋暖色公寓 + 坡屋顶 + 屋顶水箱 + 绿化庭院
        const b1 = stdMat(0xffffff, { map: tex.resFacade, roughness: 0.72 });
        const b2 = stdMat(0xfde68a, { map: tex.resFacade, roughness: 0.72 });
        const rMat = stdMat(0xb45309, { roughness: 0.75 });
        [
          { x: -0.21, z: -0.16, w: 0.32, d: 0.26, h: 0.54, m: b1 },
          { x: 0.20, z: -0.12, w: 0.29, d: 0.27, h: 0.42, m: b2 },
          { x: -0.14, z: 0.20, w: 0.35, d: 0.24, h: 0.34, m: b2 },
        ].forEach((tw) => {
          addP(grp, new THREE.BoxGeometry(tw.w, tw.h, tw.d), tw.m, tw.x, 0.06 + tw.h / 2, tw.z);
          addP(grp, new THREE.BoxGeometry(tw.w + 0.03, 0.035, tw.d + 0.03), rMat, tw.x, 0.06 + tw.h + 0.015, tw.z);
          addP(grp, new THREE.BoxGeometry(0.08, 0.045, 0.07), stdMat(0x94a3b8), tw.x + 0.05, 0.06 + tw.h + 0.05, tw.z, 0, 0, 0, false);
          for (let fy = 0.18; fy < tw.h; fy += 0.14) {
            addP(grp, new THREE.BoxGeometry(tw.w + 0.012, 0.04, tw.d + 0.012), winMat, tw.x, fy, tw.z, 0, 0, 0, false);
          }
        });
        addMiniTree(grp, 0.23, 0.22, 0.95);
        addMiniTree(grp, 0.33, 0.14, 0.78);
      }

      // 失电红灯闪烁屋顶警报器
      const blackoutOrb = new THREE.Mesh(
        this._sharedSphereGeo,
        new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.95 })
      );
      blackoutOrb.scale.set(1.4, 1.4, 1.4);
      blackoutOrb.position.y = bt === "commercial" ? 1.24 : 0.84;
      blackoutOrb.visible = false;
      grp.userData.blackoutOrb = blackoutOrb;
      grp.add(blackoutOrb);
    }

    // 隐形拾取碰撞盒，让鼠标点高楼和风机百发百中
    const hitBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.86, 1.32, 0.86),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitBox.position.y = 0.56;
    hitBox.userData = { nodeId: node.id, gx: node.x, gy: node.y };
    grp.add(hitBox);
    grp.userData.hitBox = hitBox;

    return grp;
  }

  // ==================== 3. 真实防穿模 3D 悬链线输电走廊与能量球 ====================
  _nodeAnchorWorld(node) {
    const baseElev = this._sampleFineElevM(node.x + 0.5, node.y + 0.5);
    const tile = this.state.tiles[node.y][node.x];
    const hOffset = node.btype === "wind" ? 0.68 : node.btype === "substation" ? 0.62 : 0.48;
    return this.gridToWorld(node.x + 0.5, node.y + 0.5, tile.is_river ? tile.elevation_m - 2 : baseElev, hOffset);
  }

  _buildLineCurve(nu, nv) {
    const p1 = this._nodeAnchorWorld(nu);
    const p2 = this._nodeAnchorWorld(nv);
    const segs = 8;
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const gx = (nu.x + 0.5) * (1 - t) + (nv.x + 0.5) * t;
      const gy = (nu.y + 0.5) * (1 - t) + (nv.y + 0.5) * t;
      const linearY = p1.y * (1 - t) + p2.y * t;
      const sag = -Math.sin(t * Math.PI) * 0.16;
      const groundY = this._sampleFineElevM(gx, gy) * this.ELEV_SCALE + 0.40;
      const y = i === 0 ? p1.y : i === segs ? p2.y : Math.max(linearY + sag, groundY);
      pts.push(new THREE.Vector3(p1.x * (1 - t) + p2.x * t, y, p1.z * (1 - t) + p2.z * t));
    }
    return new THREE.CatmullRomCurve3(pts);
  }

  _rebuildLines3D() {
    this._clearGroup(this.linesGroup);
    this.lineObjs = {};
    if (!this.state) return;

    const nodeMap = {};
    this.state.nodes.forEach((n) => (nodeMap[n.id] = n));

    for (const l of this.state.lines) {
      const nu = nodeMap[l.u], nv = nodeMap[l.v];
      if (!nu || !nv) continue;
      const curve = this._buildLineCurve(nu, nv);
      const radius = (l.voltage_kv === 35 ? 0.048 : l.upgraded ? 0.038 : 0.026) * (l.bundled ? 1.18 : 1.0);

      const mat = new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: 0x0891b2,
        emissiveIntensity: 0.45,
        roughness: 0.35,
        transparent: l.tripped,
        opacity: l.tripped ? 0.38 : 0.96,
      });
      const tubeGeo = new THREE.TubeGeometry(curve, 22, radius, 6, false);
      const mesh = new THREE.Mesh(tubeGeo, mat);
      this.linesGroup.add(mesh);

      // 双分裂导线或 35kV 副导线/高压晕光管
      let haloMesh = null;
      if (!l.tripped && (l.voltage_kv === 35 || l.bundled)) {
        const hMat = new THREE.MeshBasicMaterial({
          color: l.voltage_kv === 35 ? 0xfacc15 : 0xe0f2fe,
          transparent: true,
          opacity: l.voltage_kv === 35 ? 0.26 : 0.42,
        });
        const hGeo = new THREE.TubeGeometry(curve, 18, radius * (l.voltage_kv === 35 ? 2.1 : 1.45), 6, false);
        haloMesh = new THREE.Mesh(hGeo, hMat);
        this.linesGroup.add(haloMesh);
      }

      // 长距离翻山跨距自动立中间输电铁塔！
      const dist = Math.hypot(nu.x - nv.x, nu.y - nv.y);
      if (dist >= 4.6) {
        const midPt = curve.getPoint(0.5);
        const midGx = (nu.x + nv.x) * 0.5 + 0.5;
        const midGy = (nu.y + nv.y) * 0.5 + 0.5;
        const gY = this._sampleFineElevM(midGx, midGy) * this.ELEV_SCALE;
        const hTower = Math.max(0.35, midPt.y - gY + 0.05);
        const pylon = new THREE.Mesh(
          new THREE.CylinderGeometry(0.025, 0.075, hTower, 4),
          new THREE.MeshStandardMaterial({ color: l.voltage_kv === 35 ? 0xeab308 : 0x94a3b8, metalness: 0.6, roughness: 0.4 })
        );
        pylon.position.set(midPt.x, gY + hTower * 0.5, midPt.z);
        pylon.castShadow = true;
        this.linesGroup.add(pylon);
      }

      // 流动能量光球 (3~5 颗)
      const orbCount = l.voltage_kv === 35 ? 5 : l.upgraded ? 4 : 3;
      const orbs = [];
      const orbMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      for (let k = 0; k < orbCount; k++) {
        const orb = new THREE.Mesh(this._sharedSphereGeo, orbMat);
        const s = l.voltage_kv === 35 ? 0.95 : 0.72;
        orb.scale.set(s, s, s);
        orb.visible = !l.tripped;
        this.linesGroup.add(orb);
        orbs.push(orb);
      }

      this.lineObjs[l.id] = { curve, mesh, mat, haloMesh, orbs, orbMat };
    }
  }

  // ==================== 4. 故障事件侦测：分叉闪电 + 电弧火花 + 镜头震动 + 音效 ====================
  _detectEventsForVfxAndSfx(newState) {
    const sfx = window.gridSfx;
    const curTripped = new Set((newState.lines || []).filter((l) => l.tripped).map((l) => l.id));

    if (this._prevTrippedSet !== null) {
      for (const lid of curTripped) {
        if (!this._prevTrippedSet.has(lid)) {
          // 捕捉到新跳闸线路！劈下分叉闪电 + 炸开电弧火花 + 镜头微震 + 雷电电弧音效！
          this._spawnLightningAndArcOnLine(lid, newState);
          if (sfx) sfx.playThunderAndArc();
        }
      }
      // 侦测严重过载新出现
      const hasSevereOverload = (newState.lines || []).some((l) => !l.tripped && l.loading_pct >= 100);
      if (hasSevereOverload && sfx) sfx.playOverloadWarn();
    }
    this._prevTrippedSet = curTripped;

    // 侦测无功档位切换冲击波
    (newState.nodes || []).forEach((n) => {
      if (n.btype === "capacitor" || n.btype === "reactor") {
        const prev = this._prevNodeTaps[n.id];
        if (prev !== undefined && prev !== n.tap_steps) {
          const wp = this.gridToWorld(n.x + 0.5, n.y + 0.5, null, 0.12);
          this._spawnShockwave(wp, n.btype === "reactor" ? 0xc084fc : 0x38bdf8, 2.2);
          if (sfx) sfx.playBreaker(n.tap_steps > prev);
        }
        this._prevNodeTaps[n.id] = n.tap_steps;
      } else if (newState.catalog && newState.catalog[n.btype] && newState.catalog[n.btype].category === "load") {
        const prevP = this._prevPoweredMap[n.id];
        if (prevP === true && !n.powered) {
          const wp = this.gridToWorld(n.x + 0.5, n.y + 0.5, null, 0.15);
          this._spawnShockwave(wp, 0xef4444, 2.8);
          this.floatingAlerts.push({
            worldPos: wp.clone().add(new THREE.Vector3(0, 1.1, 0)),
            text: `🚨 ${n.label} 突发失电黑灯！`,
            color: "#fca5a5",
            bg: "rgba(153,27,27,0.92)",
            life: 2.6,
            maxLife: 2.6,
          });
          if (sfx) sfx.playBlackoutAlarm();
        } else if (prevP === false && n.powered) {
          // 黑灯城区恢复通电亮灯瞬间爆发爽感特效！
          const wp = this.gridToWorld(n.x + 0.5, n.y + 0.5, null, 0.16);
          this._spawnShockwave(wp, 0x34d399, 3.1);
          this._spawnShockwave(wp.clone().add(new THREE.Vector3(0, 0.06, 0)), 0xfde047, 2.1);
          this.floatingAlerts.push({
            worldPos: wp.clone().add(new THREE.Vector3(0, 1.25, 0)),
            text: `💡 ${n.label} 通电亮灯！`,
            color: "#fef08a",
            bg: "rgba(6,95,70,0.94)",
            life: 2.8,
            maxLife: 2.8,
          });
          if (sfx) sfx.playChime(false);
        }
        this._prevPoweredMap[n.id] = n.powered;
      }
    });

    // 侦测黄金选址暴击事件，在 3D 建筑正上方炸开金色光环 + 金色庆贺火花 + 浮动大字幕！
    const ev = newState.game && newState.game.last_game_event;
    if (ev && ev.seq > this._lastGameEventSeq) {
      this._lastGameEventSeq = ev.seq;
      if (ev.kind === "crit") {
        const wp = this.gridToWorld(ev.x + 0.5, ev.y + 0.5, null, 0.18);
        this._spawnShockwave(wp, 0xfbbf24, 3.2);
        this._spawnShockwave(wp.clone().add(new THREE.Vector3(0, 0.08, 0)), 0xfef08a, 2.0);
        for (let i = 0; i < 16; i++) {
          const sMat = new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xfbbf24 : 0xfef08a, transparent: true, opacity: 1 });
          const sp = new THREE.Mesh(this._sharedSparkGeo, sMat);
          sp.position.copy(wp).add(new THREE.Vector3(0, 0.35, 0));
          const ang = (i / 16) * Math.PI * 2;
          const spd = 1.1 + Math.random() * 1.9;
          this.vfxGroup.add(sp);
          this.sparks.push({
            mesh: sp, mat: sMat,
            vx: Math.cos(ang) * spd, vy: 2.4 + Math.random() * 1.8, vz: Math.sin(ang) * spd,
            life: 0.75, maxLife: 0.75,
          });
        }
        this.floatingAlerts.push({
          worldPos: wp.clone().add(new THREE.Vector3(0, 1.4, 0)),
          text: `${ev.title} ${ev.detail}`,
          color: "#fef08a",
          bg: "rgba(146,64,14,0.95)",
          life: 3.4,
          maxLife: 3.4,
        });
        if (sfx) sfx.playChime(true);
      }
    }

    // 侦测 UVLS 低电压自动减载动作
    if (newState.sim && newState.sim.uvls_shed_kw > 1 && newState.sim.step !== this._prevUvlsStep) {
      this._prevUvlsStep = newState.sim.step;
      const centerPos = new THREE.Vector3(2.5, 2.2, 0.5);
      this.floatingAlerts.push({
        worldPos: centerPos,
        text: `⚡ UVLS 低电压自动减载 -${newState.sim.uvls_shed_kw.toFixed(0)}kW 保主网！`,
        color: "#fde047",
        bg: "rgba(124,45,18,0.94)",
        life: 3.0,
        maxLife: 3.0,
      });
      if (sfx) sfx.playBlackoutAlarm();
    }
  }

  _spawnLightningAndArcOnLine(lineId, st) {
    const line = (st.lines || []).find((l) => l.id === lineId);
    if (!line) return;
    const nu = (st.nodes || []).find((n) => n.id === line.u);
    const nv = (st.nodes || []).find((n) => n.id === line.v);
    if (!nu || !nv) return;

    const hitPos = this.lineObjs[lineId]
      ? this.lineObjs[lineId].curve.getPoint(0.5)
      : this.gridToWorld((nu.x + nv.x) * 0.5 + 0.5, (nu.y + nv.y) * 0.5 + 0.5, null, 0.6);

    // 1. 锯齿分叉 3D 闪电柱 (主干 + 2 条支叉)
    const skyPos = hitPos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.8, 8.5, (Math.random() - 0.5) * 1.8));
    const boltVerts = [];
    const segs = 10;
    let prev = skyPos.clone();
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const jitter = i === segs ? 0 : 0.42 * (1 - t * 0.5);
      const cur = new THREE.Vector3(
        skyPos.x + (hitPos.x - skyPos.x) * t + (Math.random() - 0.5) * jitter,
        skyPos.y + (hitPos.y - skyPos.y) * t,
        skyPos.z + (hitPos.z - skyPos.z) * t + (Math.random() - 0.5) * jitter
      );
      boltVerts.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);
      if (i === 4 || i === 7) {
        const branch = cur.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.6, -1.3, (Math.random() - 0.5) * 1.6));
        boltVerts.push(cur.x, cur.y, cur.z, branch.x, branch.y, branch.z);
      }
      prev = cur;
    }
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute("position", new THREE.Float32BufferAttribute(boltVerts, 3));
    const bMat = new THREE.LineBasicMaterial({ color: 0xf5d0fe, transparent: true, opacity: 1.0 });
    const bolt = new THREE.LineSegments(bGeo, bMat);
    this.vfxGroup.add(bolt);
    this.lightnings.push({ mesh: bolt, mat: bMat, life: 0.48, maxLife: 0.48 });

    // 2. 高压电弧火花飞溅粒子 (26 颗)
    const sparkCnt = this.highQuality ? 26 : 12;
    for (let i = 0; i < sparkCnt; i++) {
      const sMat = new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0x67e8f9 : 0xfef08a, transparent: true, opacity: 1.0 });
      const sp = new THREE.Mesh(this._sharedSparkGeo, sMat);
      sp.position.copy(hitPos);
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 3.2;
      this.vfxGroup.add(sp);
      this.sparks.push({
        mesh: sp,
        mat: sMat,
        vx: Math.cos(ang) * spd,
        vy: 1.6 + Math.random() * 2.8,
        vz: Math.sin(ang) * spd,
        life: 0.55 + Math.random() * 0.35,
        maxLife: 0.9,
      });
    }

    // 3. 故障爆裂冲击环 + 浮动告警 + 屏幕微震
    this._spawnShockwave(hitPos, 0xef4444, 3.0);
    this.floatingAlerts.push({
      worldPos: hitPos.clone().add(new THREE.Vector3(0, 0.9, 0)),
      text: `💥 ${lineId} 跳闸断路！`,
      color: "#fef08a",
      bg: "rgba(220,38,38,0.94)",
      life: 2.5,
      maxLife: 2.5,
    });
    if (this.highQuality) {
      this.shakeTime = 0.38;
      this.shakeAmp = 0.26;
    }
  }

  _spawnShockwave(pos, hexColor, maxScale = 2.4) {
    const mat = new THREE.MeshBasicMaterial({ color: hexColor, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(this._sharedRingGeo, mat);
    ring.position.copy(pos);
    this.vfxGroup.add(ring);
    this.shockwaves.push({ mesh: ring, mat, life: 0.75, maxLife: 0.75, maxScale });
  }

  _spawnSmokePuff(pos, hexColor = 0x94a3b8, riseSpd = 0.65, size = 1.0) {
    if (!this.highQuality && this.smokePuffs.length > 18) return;
    if (this.smokePuffs.length > 75) return;
    const mat = new THREE.MeshBasicMaterial({ color: hexColor, transparent: true, opacity: 0.46, depthWrite: false });
    const puff = new THREE.Mesh(this._sharedSphereGeo, mat);
    puff.position.copy(pos);
    puff.scale.setScalar(size);
    this.vfxGroup.add(puff);
    this.smokePuffs.push({
      mesh: puff,
      mat,
      vx: (Math.random() - 0.5) * 0.35,
      vy: riseSpd + Math.random() * 0.3,
      vz: (Math.random() - 0.5) * 0.35,
      baseSize: size,
      life: 1.1,
      maxLife: 1.1,
    });
  }

  // ==================== 5. 逐帧动画：24h 昼夜光照、天气流线、积雨云雷雨与建筑动态 ====================
  _updateDayNightAndAtmosphere() {
    if (!this.state || !this.state.sim) return;
    const s = this.state.sim;
    const parts = (s.time_str || "12:00").split(":");
    const hr = parseInt(parts[0], 10) + parseInt(parts[1] || "0", 10) / 60;

    // 太阳高度角：06:00 日出 -> 12:30 正午 -> 19:00 日落
    const sunElev = Math.sin(((hr - 6.2) / 12.6) * Math.PI);
    const dayFactor = Math.max(0, Math.min(1, (sunElev + 0.16) / 0.55));
    const duskFactor = Math.max(0, 1 - Math.abs(sunElev - 0.08) / 0.26);
    const sunAzimuth = ((hr - 12.5) / 12.0) * Math.PI * 0.75;

    const sunY = Math.max(4.5, 8 + Math.max(0, sunElev) * 18);
    const sunX = Math.sin(sunAzimuth) * 20;
    const sunZ = Math.cos(sunAzimuth) * 14 + 4;
    this.sunLight.position.set(sunX, sunY, sunZ);

    // 天空与雾色随昼夜 + 41℃ 厄尔尼诺热浪平滑渐变
    const nightCol = new THREE.Color(0x050b18);
    const dayCol = new THREE.Color(s.season === "winter" ? 0x16263d : 0x0c1e35);
    const duskCol = new THREE.Color(0x2d161e);
    const sky = nightCol.clone().lerp(dayCol, dayFactor).lerp(duskCol, duskFactor * 0.65);

    const temp = s.temperature_c || 26;
    if (temp > 36.5) {
      const heatT = Math.min(0.45, (temp - 36.5) * 0.065);
      sky.lerp(new THREE.Color(0x3b150b), heatT);
    }
    this.scene.background.copy(sky);
    this.scene.fog.color.copy(sky);
    this.scene.fog.density = temp > 37 ? 0.017 : 0.013;

    // 太阳色温与强度
    const sunCol = new THREE.Color(0x60a5fa) // 月光冷蓝
      .lerp(new THREE.Color(0xfffbeb), dayFactor)
      .lerp(new THREE.Color(0xfb923c), duskFactor * 0.78);
    this.sunLight.color.copy(sunCol);
    this.sunLight.intensity = 0.26 + 0.76 * dayFactor;
    this.hemiLight.intensity = 0.32 + 0.36 * dayFactor;

    this._isNightNow = dayFactor < 0.42;
  }

  _updateDynamicEntities(dt) {
    if (!this.state || !this.state.sim) return;
    const s = this.state.sim;

    // 1. 河流动态水波与涨枯水期宽窄变化
    if (this.riverMesh && this._riverBaseVerts) {
      const pos = this.riverMesh.geometry.attributes.position;
      const drought = s.drought_factor || 1.0;
      const widthScale = Math.max(0.58, Math.min(1.38, 0.65 + drought * 0.45));
      for (let i = 0; i < this._riverBaseVerts.length; i++) {
        const b = this._riverBaseVerts[i];
        const wave = Math.sin(this.animTime * 3.8 - b.t * 18) * 0.016;
        const hw = 0.40 * widthScale * (1 + 0.06 * Math.sin(this.animTime * 2.4 + i));
        pos.setXYZ(i * 2, b.wx - b.nx * hw, b.wy + wave, b.wz - b.nz * hw);
        pos.setXYZ(i * 2 + 1, b.wx + b.nx * hw, b.wy + wave, b.wz + b.nz * hw);
      }
      pos.needsUpdate = true;

      // 高落差急流跌水白沫粒子
      if (this.highQuality && this.waterfallSpots && Math.random() < 0.38 * drought) {
        const sp = this.waterfallSpots[Math.floor(Math.random() * this.waterfallSpots.length)];
        if (sp) {
          const wp = this.gridToWorld(sp.gx + (Math.random() - 0.5) * 0.35, sp.gy + (Math.random() - 0.5) * 0.35, sp.elevM - 2, 0.05);
          this._spawnSmokePuff(wp, 0xe0f2fe, 0.45, 0.65);
        }
      }
    }

    // 2. 更新各建筑动画（新建弹性落地、风机转速、水坝库容与泄洪雾、燃机冒烟、储能呼吸、夜晚灯光与停电红灯）
    for (const node of this.state.nodes) {
      const grp = this.nodeGroups[node.id];
      if (!grp) continue;
      const ud = grp.userData;
      const tile = this.state.tiles[node.y][node.x];

      // 新建建筑 & Lv.2 二期跨格扩建弹性过冲落地动画 (0.42s)
      if (ud.popT && ud.popT < 1.0) {
        ud.popT = Math.min(1.0, ud.popT + dt / 0.42);
        const p = ud.popT;
        const sc = p < 1.0 ? Math.min(1.22, p * 1.35) + Math.sin(p * Math.PI * 1.5) * 0.18 * (1 - p) : 1.0;
        grp.scale.set(sc, sc, sc);
      }
      if (ud.phase2PopT && ud.phase2PopT < 1.0 && ud.phase2Grp) {
        ud.phase2PopT = Math.min(1.0, ud.phase2PopT + dt / 0.46);
        const p = ud.phase2PopT;
        const sc = p < 1.0 ? Math.min(1.24, p * 1.35) + Math.sin(p * Math.PI * 1.5) * 0.20 * (1 - p) : 1.0;
        ud.phase2Grp.scale.set(sc, sc, sc);
      }

      // 选中环与电压越限脉冲环
      const isSel = this.selectedNodeId === node.id || this.lineStartNodeId === node.id;
      const showVolt = this.overlayMode === "voltage" || node.voltage_status !== "OK";
      if (isSel) {
        ud.statusRing.material.color.setHex(this.lineStartNodeId === node.id ? 0xf59e0b : 0x22d3ee);
        ud.statusRing.material.opacity = 0.92;
      } else if (showVolt) {
        const pulse = 0.5 + 0.45 * Math.sin(this.animTime * 6.2);
        const col = node.voltage_status === "LOW" ? 0xf97316 : node.voltage_status === "HIGH" ? 0xd946ef : 0x34d399;
        ud.statusRing.material.color.setHex(col);
        ud.statusRing.material.opacity = node.voltage_status === "OK" ? 0.35 : pulse;
      } else {
        ud.statusRing.material.opacity = 0.0;
      }

      if (node.btype === "wind" && ud.rotor) {
        const localWind = (s.wind_speed_ms || 1) * tile.wind_mult;
        ud.rotor.rotation.z -= localWind * 0.42 * dt;
        if (ud.beacon) ud.beacon.visible = this._isNightNow && Math.sin(this.animTime * 4 + node.x) > 0;
      } else if (node.btype === "pv" && ud.pvMat) {
        const sunLit = (s.solar_factor || 0) * (1 - (node.cloud_shade || 0) * 0.85);
        ud.pvMat.emissiveIntensity = 0.06 + sunLit * 0.45;
      } else if ((node.btype === "hydro" || node.btype === "pumped_hydro") && ud.resPool) {
        const soc = Math.max(0.12, node.soc || 0.5);
        ud.resPool.scale.y = soc;
        ud.resPool.position.y = 0.08 + soc * 0.22;
        if (node.btype === "pumped_hydro") {
          ud.waterMat.color.setHex(node.output_kw < -5 ? 0x22d3ee : node.output_kw > 5 ? 0x34d399 : 0x2dd4bf);
        } else if (node.spillage_kw > 5 && Math.random() < 0.45) {
          const wp = grp.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.4, 0.25, 0.28));
          this._spawnSmokePuff(wp, 0xe0f2fe, 0.55, 0.85);
        }
      } else if (node.btype === "gt" && ud.gtGlowMat) {
        const ratio = Math.min(1, (node.output_kw || 0) / 300);
        ud.gtGlowMat.emissiveIntensity = 0.15 + ratio * 0.85;
        if (ratio > 0.12 && Math.random() < ratio * 0.28) {
          const stackX = Math.random() < 0.5 ? -0.17 : 0.17;
          const wp = grp.position.clone().add(new THREE.Vector3(stackX, 0.96, -0.1));
          this._spawnSmokePuff(wp, 0x64748b, 0.72, 0.75);
        }
      } else if (node.btype === "bess" && ud.bessCore) {
        const soc = Math.max(0.12, node.soc || 0.5);
        ud.bessCore.scale.y = soc;
        ud.bessCore.position.y = 0.08 + soc * 0.22;
        const col = soc <= 0.18 ? 0xef4444 : soc <= 0.35 ? 0xf59e0b : 0x34d399;
        ud.bessMat.color.setHex(col);
        ud.bessMat.emissive.setHex(col);
        ud.bessMat.emissiveIntensity = 0.35 + (Math.abs(node.output_kw) > 10 ? 0.35 * (0.5 + 0.5 * Math.sin(this.animTime * 6)) : 0);
      } else if ((node.btype === "capacitor" || node.btype === "reactor") && ud.tapStages) {
        const taps = node.tap_steps || 0;
        ud.tapStages.forEach((st, idx) => {
          const on = idx < taps;
          st.mat.emissiveIntensity = on ? 0.65 : 0.04;
          st.mat.color.setHex(on ? (st.isReac ? 0xd97706 : 0x38bdf8) : 0x475569);
          st.mesh.scale.y = on ? 1.04 : 0.90;
        });
      } else if (ud.winMat) {
        // 城市楼宇：夜晚通电亮起万家灯火；一旦停电瞬间熄灭变黑 + 屋顶红灯急闪！
        if (!node.powered) {
          ud.winMat.color.setHex(0x1e293b);
          ud.winMat.emissiveIntensity = 0.0;
          if (ud.crossMat) ud.crossMat.emissiveIntensity = 0.08;
          if (ud.blackoutOrb) {
            ud.blackoutOrb.visible = true;
            const p = 1.1 + 0.45 * Math.sin(this.animTime * 9);
            ud.blackoutOrb.scale.setScalar(p);
          }
        } else {
          const baseHex = node.btype === "commercial" ? 0x38bdf8 : node.btype === "hospital" ? 0xf1f5f9 : 0xfbbf24;
          ud.winMat.color.setHex(baseHex);
          ud.winMat.emissiveIntensity = this._isNightNow ? 0.85 : 0.22;
          if (ud.crossMat) ud.crossMat.emissiveIntensity = 0.85;
          if (ud.blackoutOrb) ud.blackoutOrb.visible = false;
        }
      }
    }

    // 3. 更新 3D 输电线颜色、潮流能量球、严重过载发红冒烟 & 跳闸断口零星电火花
    for (const l of this.state.lines) {
      const obj = this.lineObjs[l.id];
      if (!obj) continue;
      const isSel = this.selectedLineId === l.id || this.hoverLineId === l.id;

      let col = 0x22d3ee;
      let emi = 0.45;
      if (l.tripped) {
        col = 0xef4444; emi = 0.25;
      } else if (this.overlayMode === "loss") {
        const lp = l.loss_pct || 0;
        if (lp >= 6.5 || (l.loss_kw || 0) >= 18) { col = 0xf97316; emi = 0.85; }
        else if (lp >= 3.0 || (l.loss_kw || 0) >= 7) { col = 0xfacc15; emi = 0.65; }
        else { col = 0x34d399; emi = 0.45; }
      } else if (l.loading_pct >= 98) {
        col = 0xef4444;
        emi = 0.65 + 0.35 * Math.sin(this.animTime * 10);
        // 过载发热冒烟动画！
        if (Math.random() < 0.26) {
          const pt = obj.curve.getPoint(0.2 + Math.random() * 0.6);
          this._spawnSmokePuff(pt, 0x94a3b8, 0.62, 0.85);
        }
      } else if (l.loading_pct >= 75) {
        col = 0xf59e0b; emi = 0.6;
      } else if (l.voltage_kv === 35) {
        col = 0xc084fc; emi = 0.55;
      }
      if (isSel) emi += 0.35;

      obj.mat.color.setHex(col);
      obj.mat.emissive.setHex(col);
      obj.mat.emissiveIntensity = emi;

      // 跳闸线路断口偶发滋滋残余电火花
      if (l.tripped && this.highQuality && Math.random() < 0.05) {
        const mid = obj.curve.getPoint(0.5);
        const sMat = new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 1 });
        const sp = new THREE.Mesh(this._sharedSparkGeo, sMat);
        sp.position.copy(mid);
        this.vfxGroup.add(sp);
        this.sparks.push({
          mesh: sp, mat: sMat,
          vx: (Math.random() - 0.5) * 1.5, vy: 0.8 + Math.random() * 1.2, vz: (Math.random() - 0.5) * 1.5,
          life: 0.35, maxLife: 0.35,
        });
      }

      // 沿悬链线运动的 3D 潮流光球
      const flow = l.flow_kw || 0;
      const activeFlow = !l.tripped && Math.abs(flow) > 3;
      const dir = flow >= 0 ? 1 : -1;
      const spd = 0.22 + Math.min(1.15, Math.abs(flow) / 340);
      obj.orbMat.color.setHex(l.loading_pct >= 95 ? 0xfecaca : l.voltage_kv === 35 ? 0xfef08a : 0xffffff);
      obj.orbs.forEach((orb, k) => {
        orb.visible = activeFlow;
        if (activeFlow) {
          const t = ((this.animTime * spd * dir + k / obj.orbs.length) % 1 + 1) % 1;
          orb.position.copy(obj.curve.getPoint(t));
        }
      });
    }

    // 4. 更新体积 3D 积雨云、地表云影与云内闪电闪烁
    this._updateClouds3D();

    // 5. 更新 3D 山脊风场流线、雨雪/热浪粒子与瞬态特效池
    this._updateWeatherAndVfxPools(dt);
  }

  _updateClouds3D() {
    const activeIds = new Set();
    for (const c of this.state.clouds || []) {
      activeIds.add(c.id);
      let cg = this.cloudGroups[c.id];
      if (!cg) {
        cg = new THREE.Group();
        const cMat = new THREE.MeshStandardMaterial({
          color: 0x64748b,
          emissive: 0x1e293b,
          emissiveIntensity: 0.2,
          roughness: 0.95,
          transparent: true,
          opacity: 0.84,
          flatShading: true,
        });
        const puffs = [
          [0, 0, 0, 1.0],
          [-0.65, -0.1, 0.2, 0.75],
          [0.68, -0.08, -0.15, 0.78],
          [0.15, 0.28, 0.25, 0.7],
          [-0.25, 0.2, -0.35, 0.68],
        ];
        const puffGeo = new THREE.DodecahedronGeometry(0.85, 1);
        puffs.forEach(([ox, oy, oz, sc]) => {
          const m = new THREE.Mesh(puffGeo, cMat);
          m.position.set(ox, oy, oz);
          m.scale.set(sc * 1.3, sc * 0.72, sc * 1.1);
          cg.add(m);
        });

        // 地表投射软阴影圆盘
        const shGeo = new THREE.CircleGeometry(1.0, 20);
        shGeo.rotateX(-Math.PI / 2);
        const shMat = new THREE.MeshBasicMaterial({ color: 0x020617, transparent: true, opacity: 0.36, depthWrite: false });
        const shadowDisc = new THREE.Mesh(shGeo, shMat);
        cg.userData = { cMat, shadowDisc };
        this.cloudsGroup.add(cg, shadowDisc);
        this.cloudGroups[c.id] = cg;
      }

      const wp = this.gridToWorld(c.x, c.y, 0, 0);
      const skyY = 5.8 + Math.sin(this.animTime * 1.2 + c.x) * 0.12;
      const radScale = (c.radius || 2.5) * 0.48;
      cg.position.set(wp.x, skyY, wp.z);
      cg.scale.setScalar(radScale);

      // 云内雷光偶发闪烁！
      const flash = Math.sin(this.animTime * 19 + c.x * 7) > 0.965;
      cg.userData.cMat.emissive.setHex(flash ? 0xc084fc : 0x1e293b);
      cg.userData.cMat.emissiveIntensity = flash ? 1.1 : 0.18;

      const gElev = this._sampleFineElevM(c.x, c.y) * this.ELEV_SCALE;
      const sd = cg.userData.shadowDisc;
      sd.position.set(wp.x, gElev + 0.04, wp.z);
      sd.scale.setScalar(c.radius * 0.82);
    }

    Object.keys(this.cloudGroups).forEach((id) => {
      if (!activeIds.has(id)) {
        const cg = this.cloudGroups[id];
        this.cloudsGroup.remove(cg, cg.userData.shadowDisc);
        delete this.cloudGroups[id];
      }
    });
  }

  _updateWeatherAndVfxPools(dt) {
    const s = this.state.sim;
    const cols = this.state.cols, rows = this.state.rows;

    // A. 3D 山脊风场流线
    if (this.highQuality && this.windLines.visible) {
      const wSpd = s.wind_speed_ms || 1.0;
      const posAttr = this.windLines.geometry.attributes.position;
      this.windMat.opacity = wSpd < 2.2 ? 0.11 : Math.min(0.46, 0.18 + wSpd * 0.025);
      for (let i = 0; i < this.WIND_COUNT; i++) {
        const p = this.windParticles[i];
        const tx = Math.max(0, Math.min(cols - 1, Math.floor(p.gx)));
        const ty = Math.max(0, Math.min(rows - 1, Math.floor(p.gy)));
        const mult = this.state.tiles[ty][tx].wind_mult || 1.0;
        const stepV = wSpd * mult * p.spd * 0.36 * dt;
        p.gx += stepV;
        p.gy += stepV * 0.24;
        if (p.gx > cols + 1 || p.gy > rows + 1) {
          p.gx = -1 + Math.random() * 2;
          p.gy = Math.random() * rows;
        }
        const h1 = this._sampleFineElevM(p.gx, p.gy);
        const len = p.len * Math.min(1.6, 0.4 + wSpd * 0.11);
        const h0 = this._sampleFineElevM(p.gx - len, p.gy - len * 0.24);
        const w1 = this.gridToWorld(p.gx, p.gy, h1, p.alt);
        const w0 = this.gridToWorld(p.gx - len, p.gy - len * 0.24, h0, p.alt);
        posAttr.setXYZ(i * 2, w0.x, w0.y, w0.z);
        posAttr.setXYZ(i * 2 + 1, w1.x, w1.y, w1.z);
      }
      posAttr.needsUpdate = true;
    }

    // B. 雨丝（积雨云下方） / 冬季全图飘雪 / >37℃ 热浪上升热微粒
    const isWinter = s.season === "winter";
    const isHeat = (s.temperature_c || 25) > 37.2;
    const hasClouds = (this.state.clouds || []).length > 0;
    if (this.highQuality && (isWinter || hasClouds || isHeat)) {
      const pAttr = this.precipPoints.geometry.attributes.position;
      if (isWinter) {
        this.precipMat.color.setHex(0xf8fafc);
        this.precipMat.size = 0.13;
        this.precipMat.opacity = 0.72;
      } else if (hasClouds) {
        this.precipMat.color.setHex(0x7dd3fc);
        this.precipMat.size = 0.085;
        this.precipMat.opacity = 0.62;
      } else {
        this.precipMat.color.setHex(0xfb923c);
        this.precipMat.size = 0.10;
        this.precipMat.opacity = 0.48;
      }

      const c0 = hasClouds ? this.state.clouds[0] : null;
      const cw = c0 ? this.gridToWorld(c0.x, c0.y, 0, 0) : null;
      for (let i = 0; i < this.PRECIP_COUNT; i++) {
        const m = this.precipMeta[i];
        if (isWinter) {
          m.y -= m.spd * 1.8 * dt;
          if (m.y < 0.1) m.y = 6.2;
          pAttr.setXYZ(i, m.ox + Math.sin(this.animTime + m.phase) * 0.4, m.y, m.oz);
        } else if (hasClouds && cw) {
          const cRef = this.state.clouds[i % this.state.clouds.length];
          const cPos = this.gridToWorld(cRef.x, cRef.y, 0, 0);
          m.y -= m.spd * 7.5 * dt;
          if (m.y < 0.2) m.y = 5.4;
          const rSpan = (cRef.radius || 2.4) * 0.55;
          const rx = ((m.ox / 11) * rSpan) + (5.4 - m.y) * 0.18;
          const rz = (m.oz / 8) * rSpan;
          pAttr.setXYZ(i, cPos.x + rx, m.y, cPos.z + rz);
        } else {
          // 热浪上升热空气火星微粒
          m.y += m.spd * 1.4 * dt;
          if (m.y > 4.5) m.y = 0.2;
          pAttr.setXYZ(i, m.ox + Math.sin(this.animTime * 2 + m.phase) * 0.25, m.y, m.oz);
        }
      }
      pAttr.needsUpdate = true;
      this.precipPoints.visible = true;
    } else {
      this.precipPoints.visible = false;
    }

    // C. 闪电、电弧火花、烟雾水雾、冲击波与浮动文字衰减回收
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      this._updateCameraTransform();
    }

    for (let i = this.lightnings.length - 1; i >= 0; i--) {
      const b = this.lightnings[i];
      b.life -= dt;
      b.mat.opacity = Math.max(0, (b.life / b.maxLife) * (Math.random() > 0.25 ? 1 : 0.2));
      if (b.life <= 0) {
        this.vfxGroup.remove(b.mesh);
        b.mesh.geometry.dispose();
        b.mat.dispose();
        this.lightnings.splice(i, 1);
      }
    }

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.life -= dt;
      sp.vy -= 9.5 * dt;
      sp.mesh.position.x += sp.vx * dt;
      sp.mesh.position.y += sp.vy * dt;
      sp.mesh.position.z += sp.vz * dt;
      sp.mat.opacity = Math.max(0, sp.life / sp.maxLife);
      if (sp.life <= 0) {
        this.vfxGroup.remove(sp.mesh);
        sp.mat.dispose();
        this.sparks.splice(i, 1);
      }
    }

    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const pf = this.smokePuffs[i];
      pf.life -= dt;
      pf.mesh.position.x += pf.vx * dt;
      pf.mesh.position.y += pf.vy * dt;
      pf.mesh.position.z += pf.vz * dt;
      const prog = 1 - pf.life / pf.maxLife;
      pf.mesh.scale.setScalar(pf.baseSize * (1 + prog * 2.1));
      pf.mat.opacity = Math.max(0, 0.45 * (1 - prog));
      if (pf.life <= 0) {
        this.vfxGroup.remove(pf.mesh);
        pf.mat.dispose();
        this.smokePuffs.splice(i, 1);
      }
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      const prog = 1 - sw.life / sw.maxLife;
      sw.mesh.scale.setScalar(0.5 + prog * sw.maxScale * 2.5);
      sw.mat.opacity = Math.max(0, 0.88 * (1 - prog));
      if (sw.life <= 0) {
        this.vfxGroup.remove(sw.mesh);
        sw.mat.dispose();
        this.shockwaves.splice(i, 1);
      }
    }

    for (let i = this.floatingAlerts.length - 1; i >= 0; i--) {
      const fa = this.floatingAlerts[i];
      fa.life -= dt;
      fa.worldPos.y += 0.35 * dt;
      if (fa.life <= 0) this.floatingAlerts.splice(i, 1);
    }

    // D. 开始界面缓慢电影级环绕视角 或 Q / E 键手动旋转
    if (this.titleOrbit) {
      this.camYaw += 0.12 * dt;
      this._updateCameraTransform();
    } else if (this.keysDown.has("KeyQ")) {
      this.camYaw -= 1.45 * dt;
      this._updateCameraTransform();
    } else if (this.keysDown.has("KeyE")) {
      this.camYaw += 1.45 * dt;
      this._updateCameraTransform();
    }
  }

  // ==================== 6. Raycaster 精确 3D 拾取与选址网格按需浮现 ====================
  _raycastTileAndNode(mx, my) {
    if (!this.state || !this.terrainMesh) return { tile: null, node: null };
    this.ndcMouse.x = (mx / this.w) * 2 - 1;
    this.ndcMouse.y = -(my / this.h) * 2 + 1;
    this.raycaster.setFromCamera(this.ndcMouse, this.camera);

    // 1. 优先测 3D 建筑碰撞盒（含 Lv.2 二期扩建副格碰撞盒！）
    const hitBoxes = [];
    Object.values(this.nodeGroups).forEach((g) => {
      if (g.userData.hitBox) hitBoxes.push(g.userData.hitBox);
      if (g.userData.hitBox2) hitBoxes.push(g.userData.hitBox2);
    });
    const nodeHits = this.raycaster.intersectObjects(hitBoxes, false);
    if (nodeHits.length > 0) {
      const ud = nodeHits[0].object.userData;
      const nd = this.state.nodes.find((n) => n.id === ud.nodeId) || null;
      return { tile: { x: ud.gx, y: ud.gy }, node: nd };
    }

    // 2. 测 3D 侵蚀地形表面
    const terrHits = this.raycaster.intersectObject(this.terrainMesh, false);
    if (terrHits.length > 0) {
      const pt = terrHits[0].point;
      const gx = Math.floor(pt.x + this.state.cols * 0.5);
      const gy = Math.floor(pt.z + this.state.rows * 0.5);
      if (gx >= 0 && gx < this.state.cols && gy >= 0 && gy < this.state.rows) {
        return { tile: { x: gx, y: gy }, node: this._getNodeAt(gx, gy) };
      }
    }
    return { tile: null, node: null };
  }

  _hitTestLineScreen(mx, my, hitRadius = 13) {
    if (!this.state) return null;
    let bestId = null, bestDist = hitRadius;
    for (const l of this.state.lines) {
      const obj = this.lineObjs[l.id];
      if (!obj) continue;
      for (let t = 0.1; t <= 0.9; t += 0.1) {
        const sp = this.worldToScreen(obj.curve.getPoint(t));
        if (!sp) continue;
        const d = Math.hypot(mx - sp.x, my - sp.y);
        if (d < bestDist) { bestDist = d; bestId = l.id; }
      }
    }
    return bestId;
  }

  _isToolValidOnTile(tool, tile) {
    if (tool === "inspect" || tool === "line") return true;
    if (tool === "demolish") {
      const n = this._getNodeAt(tile.x, tile.y);
      return !!n && this.state.catalog[n.btype].category !== "load";
    }
    if (this._getNodeAt(tile.x, tile.y)) return false;
    const meta = this.state.catalog[tool];
    if (!meta) return true;
    if ((tool === "hydro" || tool === "pumped_hydro") && !tile.is_river) return false;
    if (tool === "pumped_hydro" && tile.head_m < (meta.min_head_m || 22)) return false;
    if (tool !== "hydro" && tool !== "pumped_hydro" && tile.is_river) return false;
    if (tile.slope_deg > meta.max_slope) return false;
    return true;
  }

  _updateCursorVisuals() {
    if (!this.hoverTile || !this.state) {
      this.cursorRing.visible = false;
      this.localGridLines.visible = false;
      this.previewLine.visible = false;
      this._updateExpandPreviewBox();
      return;
    }

    const { x, y } = this.hoverTile;
    const tile = this.state.tiles[y][x];
    const valid = this._isToolValidOnTile(this.tool, tile);
    const wp = this.gridToWorld(x + 0.5, y + 0.5, null, 0.08);
    this.cursorRing.position.copy(wp);
    this.cursorRingMat.color.setHex(valid ? 0x22d3ee : 0xef4444);
    this.cursorRing.visible = true;

    // 选址网格按需浮现：仅在选择建造/拆除/拉线工具时，在光标周围 3 格范围浮现贴地选址网格！
    const showBuildGrid = this.tool !== "inspect";
    this.localGridLines.visible = showBuildGrid;
    if (showBuildGrid) {
      const verts = [], cols = [];
      const span = 3;
      for (let dy = -span; dy <= span; dy++) {
        for (let dx = -span; dx <= span; dx++) {
          const tx = x + dx, ty = y + dy;
          if (tx < 0 || tx >= this.state.cols || ty < 0 || ty >= this.state.rows) continue;
          const distFade = Math.max(0.18, 1 - Math.hypot(dx, dy) / (span + 1.2));
          const ok = this._isToolValidOnTile(this.tool, this.state.tiles[ty][tx]);
          const cr = (ok ? 0.14 : 0.94) * distFade;
          const cg = (ok ? 0.85 : 0.26) * distFade;
          const cb = (ok ? 0.92 : 0.26) * distFade;

          const p00 = this.gridToWorld(tx + 0.04, ty + 0.04, null, 0.04);
          const p10 = this.gridToWorld(tx + 0.96, ty + 0.04, null, 0.04);
          const p11 = this.gridToWorld(tx + 0.96, ty + 0.96, null, 0.04);
          const p01 = this.gridToWorld(tx + 0.04, ty + 0.96, null, 0.04);
          const segs = [p00, p10, p10, p11, p11, p01, p01, p00];
          for (const p of segs) {
            verts.push(p.x, p.y, p.z);
            cols.push(cr, cg, cb);
          }
        }
      }
      this.localGridLines.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
      this.localGridLines.geometry = g;
    }

    // 拉电线工具的 3D 悬空预览线
    if (this.tool === "line" && this.lineStartNodeId) {
      const startNode = this.state.nodes.find((n) => n.id === this.lineStartNodeId);
      if (startNode) {
        const p1 = this._nodeAnchorWorld(startNode);
        const p2 = wp.clone().add(new THREE.Vector3(0, 0.35, 0));
        this.previewLine.geometry.setFromPoints([p1, p2]);
        this.previewLine.visible = true;
      } else this.previewLine.visible = false;
    } else {
      this.previewLine.visible = false;
    }
    this._updateExpandPreviewBox();
  }

  _findLocalExpansionPreview(tool, gx, gy) {
    if (!this.state || !this.state.catalog) return null;
    const meta = this.state.catalog[tool];
    if (!meta || !meta.upgrade || !meta.upgrade.expand_on_upgrade) return null;
    const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const cands = [];
    for (const [dx, dy] of dirs) {
      const nx = gx + dx, ny = gy + dy;
      if (nx < 0 || nx >= this.state.cols || ny < 0 || ny >= this.state.rows) continue;
      if (this._getNodeAt(nx, ny)) continue;
      const t = this.state.tiles[ny][nx];
      const ok =
        tool === "hydro"
          ? !!t.is_river
          : tool === "pumped_hydro"
          ? !!t.is_river || t.slope_deg <= 32
          : !t.is_river && t.slope_deg <= meta.max_slope;
      if (!ok) continue;
      let score = t.slope_deg * 1.2 + (t.biome === "urban" ? 6 : 0);
      if (tool === "pv") score -= t.solar_mult * 15;
      if (tool === "hydro" || tool === "pumped_hydro") score -= t.head_m * 0.4;
      cands.push({ x: nx, y: ny, score });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a.score - b.score);
    return { x: cands[0].x, y: cands[0].y };
  }

  _updateExpandPreviewBox() {
    if (!this.expandPreviewLines || !this.state) return;
    let target = this._externalExpandPreview;
    if (!target && this.hoverTile && this.tool !== "inspect" && this.tool !== "line" && this.tool !== "demolish") {
      const ht = this.state.tiles[this.hoverTile.y][this.hoverTile.x];
      if (this._isToolValidOnTile(this.tool, ht)) {
        target = this._findLocalExpansionPreview(this.tool, this.hoverTile.x, this.hoverTile.y);
      }
    }
    if (!target) {
      this.expandPreviewLines.visible = false;
      return;
    }
    const { x: tx, y: ty } = target;
    const verts = [];
    // 在目标格绘制双层醒目金色“远景二期扩建区”边界框 + 对角标线
    const p00 = this.gridToWorld(tx + 0.06, ty + 0.06, null, 0.07);
    const p10 = this.gridToWorld(tx + 0.94, ty + 0.06, null, 0.07);
    const p11 = this.gridToWorld(tx + 0.94, ty + 0.94, null, 0.07);
    const p01 = this.gridToWorld(tx + 0.06, ty + 0.94, null, 0.07);
    const segs = [p00, p10, p10, p11, p11, p01, p01, p00, p00, p11, p10, p01];
    segs.forEach((p) => verts.push(p.x, p.y, p.z));
    this.expandPreviewLines.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    this.expandPreviewLines.geometry = g;
    this.expandPreviewLines.visible = true;
  }

  // ==================== 7. 鼠标与触屏 3D 控制绑定 ====================
  _bindInput() {
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this._camAnim = null;
      const factor = e.deltaY < 0 ? 0.90 : 1.11;
      this.camDist = Math.max(7.0, Math.min(44.0, this.camDist * factor));
      this._updateCameraTransform();
    }, { passive: false });

    this.canvas.addEventListener("mousedown", (e) => {
      this._camAnim = null;
      this.isTouchActive = false;
      this.clearTouchPending();
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      this.dragMoved = false;
      this.dragStart = { x: mx, y: my };
      if (e.button === 2 || e.button === 1 || e.shiftKey) {
        this.pointerMode = "orbit";
        this.yawStart = this.camYaw;
        this.pitchStart = this.camPitch;
      } else if (e.button === 0) {
        this.pointerMode = "pan";
        this.targetStart.copy(this.camTarget);
      }
    });

    window.addEventListener("mousemove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      this.mouseScreen = { x: mx, y: my };

      if (this.pointerMode === "orbit") {
        const dx = mx - this.dragStart.x;
        const dy = my - this.dragStart.y;
        if (Math.hypot(dx, dy) > 5) {
          this.dragMoved = true;
          this.camYaw = this.yawStart - dx * 0.0075;
          this.camPitch = Math.max(0.34, Math.min(1.36, this.pitchStart + dy * 0.0065));
          this._updateCameraTransform();
        }
        return;
      }

      if (this.pointerMode === "pan") {
        const dx = mx - this.dragStart.x;
        const dy = my - this.dragStart.y;
        if (Math.hypot(dx, dy) > 6) {
          this.dragMoved = true;
          this._panTargetByScreenDelta(dx, dy);
        }
        return;
      }

      if (!this.state) return;
      if (mx >= 0 && my >= 0 && mx <= rect.width && my <= rect.height) {
        const hit = this._raycastTileAndNode(mx, my);
        this.hoverTile = hit.tile;
        this.hoverLineId = hit.node ? null : this._hitTestLineScreen(mx, my);
      } else {
        this.hoverTile = null;
        this.hoverLineId = null;
      }
      this._updateCursorVisuals();
    });

    window.addEventListener("mouseup", (e) => {
      if (!this.pointerMode) return;
      const mode = this.pointerMode;
      this.pointerMode = null;

      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (!this.dragMoved) {
        if (mode === "orbit" && e.button === 2) {
          // 右键轻点（未拖拽旋转镜头）-> 取消当前建造工具
          this.lineStartNodeId = null;
          if (this.cb.onCancelTool) this.cb.onCancelTool();
        } else if (mode === "pan" && e.button === 0) {
          if (mx >= 0 && my >= 0 && mx <= rect.width && my <= rect.height) {
            this._handleLeftClick(mx, my);
          }
        }
      }
    });

    // 键盘 Q / E 旋转 3D 视角，R 键复位视角
    window.addEventListener("keydown", (e) => {
      if (document.activeElement && (document.activeElement.tagName === "INPUT" || document.activeElement.tagName === "SELECT")) return;
      if (e.code === "KeyQ" || e.code === "KeyE") this.keysDown.add(e.code);
      else if (e.code === "KeyR") this.centerCamera();
    });
    window.addEventListener("keyup", (e) => this.keysDown.delete(e.code));

    // 触屏：单指平移/两段式确认建造、双指捏合缩放 + 扭转360°旋转 + 上下调俯仰角！
    this.touchPinchDist = 0;
    this.touchPinchAngle = 0;
    this.touchMidY = 0;
    this.touchStartDist = 20;
    this.touchStartYaw = 0;
    this.touchStartPitch = 0.78;
    this.touchMoved = false;
    this.touchStartPos = { x: 0, y: 0 };

    this.canvas.addEventListener("touchstart", (e) => {
      this._camAnim = null;
      this.isTouchActive = true;
      if (e.touches.length === 1) {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const tx = e.touches[0].clientX - rect.left;
        const ty = e.touches[0].clientY - rect.top;
        this.pointerMode = "pan";
        this.touchMoved = false;
        this.touchStartPos = { x: tx, y: ty };
        this.dragStart = { x: tx, y: ty };
        this.targetStart.copy(this.camTarget);
        this.mouseScreen = { x: tx, y: ty };
      } else if (e.touches.length === 2) {
        e.preventDefault();
        this.pointerMode = null;
        this.touchMoved = true;
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        this.touchPinchDist = Math.hypot(dx, dy);
        this.touchPinchAngle = Math.atan2(dy, dx);
        this.touchMidY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
        this.touchStartDist = this.camDist;
        this.touchStartYaw = this.camYaw;
        this.touchStartPitch = this.camPitch;
      }
    }, { passive: false });

    this.canvas.addEventListener("touchmove", (e) => {
      if (e.touches.length === 1 && this.pointerMode === "pan") {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const tx = e.touches[0].clientX - rect.left;
        const ty = e.touches[0].clientY - rect.top;
        const dx = tx - this.dragStart.x;
        const dy = ty - this.dragStart.y;
        if (Math.hypot(dx, dy) > 8) {
          this.touchMoved = true;
          this._panTargetByScreenDelta(dx, dy);
        }
      } else if (e.touches.length === 2 && this.touchPinchDist > 10) {
        e.preventDefault();
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const dist = Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
        this.camDist = Math.max(7.0, Math.min(44.0, this.touchStartDist * (this.touchPinchDist / Math.max(10, dist))));
        this.camYaw = this.touchStartYaw - (ang - this.touchPinchAngle);
        this.camPitch = Math.max(0.34, Math.min(1.36, this.touchStartPitch + (midY - this.touchMidY) * 0.0052));
        this._updateCameraTransform();
      }
    }, { passive: false });

    this.canvas.addEventListener("touchend", (e) => {
      if (e.touches.length === 0) {
        if (this.pointerMode === "pan" && !this.touchMoved) {
          this._handleLeftClick(this.touchStartPos.x, this.touchStartPos.y, true);
        }
        this.pointerMode = null;
        this.touchPinchDist = 0;
      }
    });
  }

  _panTargetByScreenDelta(dx, dy) {
    const panScale = this.camDist * 0.00145;
    const rightX = Math.cos(this.camYaw);
    const rightZ = -Math.sin(this.camYaw);
    const fwdX = -Math.sin(this.camYaw);
    const fwdZ = -Math.cos(this.camYaw);

    const cols = this.state ? this.state.cols : 18;
    const rows = this.state ? this.state.rows : 13;
    this.camTarget.x = Math.max(-cols * 0.6, Math.min(cols * 0.6, this.targetStart.x - (dx * rightX - dy * fwdX * 1.25) * panScale));
    this.camTarget.z = Math.max(-rows * 0.6, Math.min(rows * 0.6, this.targetStart.z - (dx * rightZ - dy * fwdZ * 1.25) * panScale));
    this._updateCameraTransform();
  }

  _getNodeAt(x, y) {
    if (!this.state) return null;
    return (
      this.state.nodes.find(
        (n) => (n.x === x && n.y === y) || (n.extra_tiles && n.extra_tiles.some((et) => et.x === x && et.y === y))
      ) || null
    );
  }

  clearTouchPending() {
    this.touchPending = null;
    if (this.isTouchActive) {
      this.hoverTile = null;
      this._updateCursorVisuals();
    }
    if (this.cb && this.cb.onTouchPreview) this.cb.onTouchPreview(null);
  }

  confirmTouchAction() {
    const p = this.touchPending;
    if (!p) return;
    this.touchPending = null;
    if (this.cb && this.cb.onTouchPreview) this.cb.onTouchPreview(null);
    if (p.kind === "build" && p.canConfirm && this.cb.onBuild) {
      this.cb.onBuild(p.x, p.y, p.tool);
    } else if (p.kind === "demolish_node" && p.canConfirm && this.cb.onDemolishNode) {
      this.cb.onDemolishNode(p.x, p.y);
    } else if (p.kind === "demolish_line" && p.canConfirm && this.cb.onDemolishLine) {
      this.cb.onDemolishLine(p.lineId);
    }
    this.hoverTile = null;
    this._updateCursorVisuals();
  }

  _buildTouchPreviewInfo(tool, tile) {
    const meta = this.state.catalog[tool];
    const valid = this._isToolValidOnTile(tool, tile);
    const isGame = this.state.app_mode === "game" && this.state.game;
    const capex = meta ? Math.round(meta.capex_wan * tile.cost_mult) : 0;
    const cashOk = !isGame || capex <= this.state.game.cash_wan;
    let title = meta ? `📍 建造 ${meta.name}${isGame ? ` (¥${capex}万)` : ""}` : "选址确认";
    let sub = `海拔 ${tile.elevation_m.toFixed(0)}m · 坡度 ${tile.slope_deg.toFixed(0)}°`;

    if (!valid) {
      if ((tool === "hydro" || tool === "pumped_hydro") && !tile.is_river) sub = `⛔ ${meta.name}只能建在河道上`;
      else if (tool === "pumped_hydro" && tile.head_m < (meta.min_head_m || 22)) sub = `⛔ 水头 ΔH=${tile.head_m.toFixed(0)}m 不足 22m`;
      else if (tool !== "hydro" && tool !== "pumped_hydro" && tile.is_river) sub = "⛔ 河道格仅可建水电/抽蓄";
      else if (meta && tile.slope_deg > meta.max_slope) sub = `⛔ 坡度 ${tile.slope_deg}° 超限 (≤${meta.max_slope}°)`;
      else sub = "⛔ 该地块已被占用";
    } else {
      if (tool === "wind") sub += ` · 风效 ${Math.round(Math.min(260, Math.pow(tile.wind_mult, 2.4) * 100))}%${tile.wind_mult >= 1.25 ? " ★暴击" : ""}`;
      else if (tool === "pv") sub += ` · 阳坡 ${Math.round(tile.solar_mult * 100)}%${tile.solar_mult >= 1.12 ? " ★暴击" : ""}`;
      else if (tool === "hydro" || tool === "pumped_hydro") sub += ` · 水头 ΔH=${tile.head_m.toFixed(0)}m${tile.head_m >= 36 ? " ★暴击" : ""}`;
      if (meta && meta.upgrade && meta.upgrade.expand_on_upgrade) {
        const expPrev = this._findLocalExpansionPreview(tool, tile.x, tile.y);
        sub += expPrev ? " · 📐可扩Lv.2" : " · ⚠周边窄难扩Lv.2";
      }
      if (!cashOk) sub = `⛔ 资金不足 (需 ¥${capex}万)`;
    }
    return { kind: "build", tool, x: tile.x, y: tile.y, title, sub, canConfirm: valid && cashOk, btnLabel: "✅ 确认建造" };
  }

  _handleLeftClick(mx, my, isTouch = false) {
    if (!this.state) return;
    const hit = this._raycastTileAndNode(mx, my);
    const g = hit.tile;
    const clickedNode = hit.node || (g ? this._getNodeAt(g.x, g.y) : null);
    const clickedLine = clickedNode ? null : this._hitTestLineScreen(mx, my, isTouch ? 26 : 13);
    this.hoverTile = g;
    this._updateCursorVisuals();

    if (this.tool === "inspect") {
      this.clearTouchPending();
      if (clickedNode) {
        this.selectedNodeId = clickedNode.id;
        this.selectedLineId = null;
        if (this.cb.onSelectNode) this.cb.onSelectNode(clickedNode);
      } else if (clickedLine) {
        this.selectedLineId = clickedLine;
        this.selectedNodeId = null;
        const lineObj = this.state.lines.find((l) => l.id === clickedLine);
        if (this.cb.onSelectLine) this.cb.onSelectLine(lineObj);
      } else if (g) {
        this.selectedNodeId = null;
        this.selectedLineId = null;
        if (this.cb.onSelectTile) this.cb.onSelectTile(this.state.tiles[g.y][g.x]);
      } else {
        this.selectedNodeId = null;
        this.selectedLineId = null;
        if (this.cb.onClearSelection) this.cb.onClearSelection();
      }
      return;
    }

    if (this.tool === "demolish") {
      if (isTouch) {
        if (clickedNode) {
          const isLoad = this.state.catalog[clickedNode.btype].category === "load";
          if (this.touchPending && this.touchPending.kind === "demolish_node" && this.touchPending.x === clickedNode.x && this.touchPending.y === clickedNode.y && !isLoad) {
            this.confirmTouchAction();
            return;
          }
          this.touchPending = {
            kind: "demolish_node",
            x: clickedNode.x,
            y: clickedNode.y,
            title: isLoad ? `⛔ 不可拆除「${clickedNode.label}」` : `🗑 拆除「${clickedNode.label}」`,
            sub: isLoad ? "城市核心负荷由系统分配，不可拆除" : `再次点击或点右侧确认（退 70% 折旧 ¥${(clickedNode.capex_wan * 0.7).toFixed(1)}万）`,
            canConfirm: !isLoad,
            btnLabel: "🗑 确认拆除",
          };
          if (this.cb.onTouchPreview) this.cb.onTouchPreview(this.touchPending);
        } else if (clickedLine) {
          if (this.touchPending && this.touchPending.kind === "demolish_line" && this.touchPending.lineId === clickedLine) {
            this.confirmTouchAction();
            return;
          }
          this.touchPending = {
            kind: "demolish_line",
            lineId: clickedLine,
            title: `🗑 拆除输电线 ${clickedLine}`,
            sub: "再次点击或点右侧确认拆除该线路",
            canConfirm: true,
            btnLabel: "🗑 确认拆线",
          };
          if (this.cb.onTouchPreview) this.cb.onTouchPreview(this.touchPending);
        } else {
          this.clearTouchPending();
        }
        return;
      }
      if (clickedNode && this.cb.onDemolishNode) this.cb.onDemolishNode(clickedNode.x, clickedNode.y);
      else if (clickedLine && this.cb.onDemolishLine) this.cb.onDemolishLine(clickedLine);
      return;
    }

    if (this.tool === "line") {
      this.clearTouchPending();
      if (!clickedNode) {
        this.lineStartNodeId = null;
        return;
      }
      if (!this.lineStartNodeId) {
        this.lineStartNodeId = clickedNode.id;
      } else if (this.lineStartNodeId === clickedNode.id) {
        this.lineStartNodeId = null;
      } else {
        if (this.cb.onAddLine) this.cb.onAddLine(this.lineStartNodeId, clickedNode.id);
        this.lineStartNodeId = null;
      }
      this._updateCursorVisuals();
      return;
    }

    if (g && this.cb.onBuild) {
      if (isTouch) {
        const tile = this.state.tiles[g.y][g.x];
        if (this.touchPending && this.touchPending.kind === "build" && this.touchPending.x === g.x && this.touchPending.y === g.y && this.touchPending.tool === this.tool && this.touchPending.canConfirm) {
          this.confirmTouchAction();
          return;
        }
        this.touchPending = this._buildTouchPreviewInfo(this.tool, tile);
        if (this.cb.onTouchPreview) this.cb.onTouchPreview(this.touchPending);
        return;
      }
      this.cb.onBuild(g.x, g.y, this.tool);
    }
  }

  // ==================== 8. 高清 Retina 2D 文字浮标与悬停评估层 ====================
  _draw2DOverlayLabels() {
    const ctx = this.hudCtx;
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.state) return;

    // 1. 资源热力图高潜力点标注
    if (this.overlayMode === "hydro" || this.overlayMode === "wind" || this.overlayMode === "solar") {
      ctx.font = "700 10px Consolas, monospace";
      ctx.textAlign = "center";
      for (let y = 0; y < this.state.rows; y++) {
        for (let x = 0; x < this.state.cols; x++) {
          const tile = this.state.tiles[y][x];
          let txt = "", col = "#e0f2fe";
          if (this.overlayMode === "hydro" && tile.is_river) {
            txt = `ΔH ${tile.head_m.toFixed(0)}m`;
            col = tile.head_m >= 38 ? "#fde047" : "#bae6fd";
          } else if (this.overlayMode === "wind" && !tile.is_river && tile.wind_mult >= 1.25) {
            txt = `${tile.wind_mult.toFixed(2)}x`;
          } else if (this.overlayMode === "solar" && !tile.is_river && tile.solar_mult >= 1.13) {
            txt = `${Math.round(tile.solar_mult * 100)}%`;
            col = "#fef08a";
          }
          if (txt) {
            const sp = this.worldToScreen(this.gridToWorld(x + 0.5, y + 0.5, null, 0.14));
            if (sp) {
              ctx.fillStyle = col;
              ctx.fillText(txt, sp.x, sp.y);
            }
          }
        }
      }
    }

    // 2. 建筑功率 / 电压 / Lv.2 悬浮胶囊
    ctx.font = "600 10.5px Consolas, Microsoft YaHei, sans-serif";
    ctx.textAlign = "center";
    for (const node of this.state.nodes) {
      const grp = this.nodeGroups[node.id];
      if (!grp) continue;
      const btype = node.btype;
      const topH = btype === "wind" || btype === "commercial" ? 1.32 : 0.92;
      const sp = this.worldToScreen(grp.position.clone().add(new THREE.Vector3(0, topH, 0)));
      if (!sp || sp.x < -40 || sp.x > this.w + 40 || sp.y < -20 || sp.y > this.h + 20) continue;

      let kwText = "";
      if (this.overlayMode === "voltage") {
        const vTag = node.voltage_status === "LOW" ? "↓欠压" : node.voltage_status === "HIGH" ? "↑过压" : "";
        kwText = node.voltage_pu > 0.1 ? `${node.voltage_pu.toFixed(3)}pu ${vTag}` : "0.000pu 失电";
      } else if (btype === "capacitor" || btype === "reactor") {
        kwText = `${node.q_kvar >= 0 ? "+" : ""}${Math.round(node.q_kvar)}kvar (${node.tap_steps}档)`;
      } else if (btype === "substation") {
        kwText = `变电 T=${node.oltc_tap.toFixed(2)}`;
      } else if (btype === "bess" || btype === "pumped_hydro") {
        const actTag = btype === "pumped_hydro" ? (node.output_kw < -5 ? "抽水" : node.output_kw > 5 ? "放水" : "待机") : "";
        kwText = `${actTag}${node.output_kw >= 0 ? "+" : ""}${Math.round(node.output_kw)}kW ${(node.soc * 100).toFixed(0)}%`;
      } else if (btype === "hydro") {
        const rIco = node.unit_role === "baseload" ? "基" : node.unit_role === "peaking" ? "调" : "🔒";
        const spTxt = node.spillage_kw > 5 ? " 弃水!" : "";
        kwText = `[${rIco}]${Math.round(node.output_kw)}kW 库${(node.soc * 100).toFixed(0)}%${spTxt}`;
      } else if (this.state.catalog[btype].category === "load") {
        const vAlert = node.voltage_status === "LOW" ? ` ↓${node.voltage_pu.toFixed(2)}` : node.voltage_status === "HIGH" ? ` ↑${node.voltage_pu.toFixed(2)}` : "";
        kwText = `${Math.round(node.served_kw)}/${Math.round(node.demand_kw)}kW${vAlert}`;
      } else {
        const rIco = btype === "gt" ? (node.unit_role === "baseload" ? "[基]" : node.unit_role === "peaking" ? "[调]" : "🔒") : "";
        kwText = `${rIco}${Math.round(node.output_kw)}kW`;
      }
      if ((node.level || 1) >= 2) kwText = `★Lv2 ${kwText}`;

      const tw = ctx.measureText(kwText).width + 10;
      ctx.fillStyle =
        !node.powered
          ? "rgba(153, 27, 27, 0.92)"
          : node.voltage_status === "HIGH"
            ? "rgba(112, 26, 117, 0.88)"
            : node.voltage_status === "LOW"
              ? "rgba(154, 52, 18, 0.88)"
              : (node.level || 1) >= 2
                ? "rgba(45, 28, 6, 0.88)"
                : "rgba(5, 10, 22, 0.78)";
      ctx.fillRect(sp.x - tw / 2, sp.y - 8, tw, 15);
      if ((node.level || 1) >= 2) {
        ctx.strokeStyle = "rgba(251, 191, 36, 0.78)";
        ctx.lineWidth = 1;
        ctx.strokeRect(sp.x - tw / 2, sp.y - 8, tw, 15);
      }
      ctx.fillStyle = !node.powered ? "#fecaca" : (node.level || 1) >= 2 ? "#fde68a" : "#e2e8f0";
      ctx.fillText(kwText, sp.x, sp.y + 3);
    }

    // 3. 输电线过载 / 跳闸 / 35kV / 线损徽章
    ctx.font = "700 10px Consolas, monospace";
    for (const l of this.state.lines) {
      const obj = this.lineObjs[l.id];
      if (!obj) continue;
      const isSel = this.selectedLineId === l.id || this.hoverLineId === l.id;
      const showLoss = this.overlayMode === "loss" && !l.tripped && (l.loss_kw || 0) >= 0.4;
      if (l.tripped || l.loading_pct >= 80 || isSel || showLoss || l.voltage_kv === 35) {
        const sp = this.worldToScreen(obj.curve.getPoint(0.5));
        if (!sp) continue;
        let txt = "";
        if (l.tripped) txt = `✕ ${l.id} 跳闸`;
        else if (showLoss) txt = `🔥${(l.loss_kw || 0).toFixed(1)}kW (${(l.loss_pct || 0).toFixed(1)}%)`;
        else if (l.voltage_kv === 35 && l.loading_pct < 80 && !isSel) txt = "35kV";
        else txt = `${l.voltage_kv === 35 ? "35kV " : ""}${Math.round(l.loading_pct)}%`;

        const bw = ctx.measureText(txt).width + 8;
        ctx.fillStyle =
          l.tripped || l.loading_pct >= 100
            ? "rgba(220,38,38,0.92)"
            : showLoss
              ? ((l.loss_pct || 0) >= 6.5 ? "rgba(194,65,12,0.94)" : "rgba(6,95,70,0.9)")
              : l.voltage_kv === 35 && l.loading_pct < 80
                ? "rgba(107,33,168,0.9)"
                : "rgba(180,83,9,0.9)";
        ctx.fillRect(sp.x - bw / 2, sp.y - 7, bw, 14);
        ctx.fillStyle = "#fff";
        ctx.fillText(txt, sp.x, sp.y + 3);
      }
    }

    // 4. 故障/UVLS 3D 空间浮动告警横幅
    ctx.font = "700 11.5px Microsoft YaHei, sans-serif";
    for (const fa of this.floatingAlerts) {
      const sp = this.worldToScreen(fa.worldPos);
      if (!sp) continue;
      ctx.save();
      ctx.globalAlpha = Math.min(1, fa.life / 0.6);
      const bw = ctx.measureText(fa.text).width + 16;
      ctx.fillStyle = fa.bg;
      ctx.beginPath();
      ctx.roundRect(sp.x - bw / 2, sp.y - 11, bw, 22, 6);
      ctx.fill();
      ctx.fillStyle = fa.color;
      ctx.fillText(fa.text, sp.x, sp.y + 4);
      ctx.restore();
    }

    // 4.5 故障线路/异常节点特写脉冲定位准星 (◎)
    if (this.focusReticle && this.focusReticle.life > 0) {
      const sp = this.worldToScreen(this.focusReticle.worldPos);
      if (sp) {
        const pulse = (this.animTime * 2.4) % 1;
        const alpha = Math.min(1, this.focusReticle.life / 0.7);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = this.focusReticle.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 14 + pulse * 22, 0, Math.PI * 2);
        ctx.stroke();
        // 十字准星刻度
        ctx.lineWidth = 2.0;
        const r = 14;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
        ctx.moveTo(sp.x - r - 7, sp.y); ctx.lineTo(sp.x - r + 3, sp.y);
        ctx.moveTo(sp.x + r - 3, sp.y); ctx.lineTo(sp.x + r + 7, sp.y);
        ctx.moveTo(sp.x, sp.y - r - 7); ctx.lineTo(sp.x, sp.y - r + 3);
        ctx.moveTo(sp.x, sp.y + r - 3); ctx.lineTo(sp.x, sp.y + r + 7);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 4.8 前 3 个新手任务的 3D 空间动态引导箭头（仅游戏模式且非开始界面/纯净模式）
    if (
      this.state.app_mode === "game" &&
      this.state.game &&
      this.state.game.mission &&
      !document.body.classList.contains("on-title") &&
      !document.body.classList.contains("pure-view")
    ) {
      this._drawMissionWorldArrows(ctx, this.state.game.mission);
    }

    // 5. 鼠标悬停地块选址评估浮标
    if (this.hoverTile && !this.pointerMode) {
      this._drawSiteHoverTooltip(ctx);
    }
  }

  _drawBouncingArrowTag(ctx, sp, label, fillCol = "#fbbf24", bgCol = "rgba(120,53,15,0.92)") {
    if (!sp || sp.x < 10 || sp.x > this.w - 10 || sp.y < 16 || sp.y > this.h - 10) return;
    const bob = Math.sin(this.animTime * 6.0) * 6;
    const ax = sp.x;
    const ay = sp.y - 24 + bob;

    ctx.save();
    // 向下锐利指示箭头三角形
    ctx.fillStyle = fillCol;
    ctx.strokeStyle = "#0b1120";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(ax, ay + 12);
    ctx.lineTo(ax - 8, ay);
    ctx.lineTo(ax - 3, ay);
    ctx.lineTo(ax - 3, ay - 9);
    ctx.lineTo(ax + 3, ay - 9);
    ctx.lineTo(ax + 3, ay);
    ctx.lineTo(ax + 8, ay);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 箭尾文字胶囊
    ctx.font = "800 11px Microsoft YaHei, sans-serif";
    ctx.textAlign = "center";
    const tw = ctx.measureText(label).width + 14;
    ctx.fillStyle = bgCol;
    ctx.strokeStyle = fillCol;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(ax - tw / 2, ay - 30, tw, 20, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#fef9c3";
    ctx.fillText(label, ax, ay - 16);
    ctx.restore();
  }

  _drawMissionWorldArrows(ctx, mission) {
    if (mission.id === "m1_lightup") {
      const darkLoads = this.state.nodes.filter((n) => this.state.catalog[n.btype].category === "load" && !n.powered);
      const sub = this.state.nodes.find((n) => n.btype === "substation");
      // 1. 流动金色虚线引导弧：变电站 -> 第 1 座黑灯城区
      if (sub && darkLoads.length > 0 && this.nodeGroups[sub.id] && this.nodeGroups[darkLoads[0].id]) {
        const sp1 = this.worldToScreen(this.nodeGroups[sub.id].position.clone().add(new THREE.Vector3(0, 0.55, 0)));
        const sp2 = this.worldToScreen(this.nodeGroups[darkLoads[0].id].position.clone().add(new THREE.Vector3(0, 0.55, 0)));
        if (sp1 && sp2) {
          const midX = (sp1.x + sp2.x) * 0.5;
          const midY = (sp1.y + sp2.y) * 0.5 - 32;
          ctx.save();
          ctx.strokeStyle = "#fde047";
          ctx.lineWidth = 3.0;
          ctx.setLineDash([8, 6]);
          ctx.lineDashOffset = -this.animTime * 42;
          ctx.beginPath();
          ctx.moveTo(sp1.x, sp1.y);
          ctx.quadraticCurveTo(midX, midY, sp2.x, sp2.y);
          ctx.stroke();
          ctx.setLineDash([]);
          // 终点小箭头头
          const ang = Math.atan2(sp2.y - midY, sp2.x - midX);
          ctx.fillStyle = "#fde047";
          ctx.beginPath();
          ctx.moveTo(sp2.x, sp2.y);
          ctx.lineTo(sp2.x - 11 * Math.cos(ang - 0.45), sp2.y - 11 * Math.sin(ang - 0.45));
          ctx.lineTo(sp2.x - 11 * Math.cos(ang + 0.45), sp2.y - 11 * Math.sin(ang + 0.45));
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
      // 2. 变电站 & 黑灯城区上方跳动引导箭头
      if (this.tool === "line" && !this.lineStartNodeId && sub && this.nodeGroups[sub.id]) {
        const spSub = this.worldToScreen(this.nodeGroups[sub.id].position.clone().add(new THREE.Vector3(0, 0.9, 0)));
        this._drawBouncingArrowTag(ctx, spSub, "① 先点变电站", "#38bdf8", "rgba(12,74,110,0.92)");
      }
      darkLoads.forEach((dk, idx) => {
        const g = this.nodeGroups[dk.id];
        if (!g) return;
        const sp = this.worldToScreen(g.position.clone().add(new THREE.Vector3(0, 1.35, 0)));
        const txt = this.lineStartNodeId ? `② 点此合闸亮灯！` : idx === 0 ? `⚡ 连此黑灯城区` : `⚡ 待通电`;
        this._drawBouncingArrowTag(ctx, sp, txt, "#fbbf24", "rgba(153,27,27,0.92)");
      });
    } else if (mission.id === "m2_green") {
      // 检查是否已有未连线的新建风光电站
      const greenNodes = this.state.nodes.filter((n) => n.btype === "wind" || n.btype === "pv");
      if (greenNodes.length > 0) {
        const gn = greenNodes[0];
        const g = this.nodeGroups[gn.id];
        if (g) {
          const sp = this.worldToScreen(g.position.clone().add(new THREE.Vector3(0, 1.4, 0)));
          this._drawBouncingArrowTag(ctx, sp, "⚡ 拉电线把绿电接入电网！", "#34d399", "rgba(6,78,59,0.94)");
        }
      } else {
        // 标出地图最佳黄金风口或黄金阳坡（引导玩家稳中第一次黄金选址暴击！）
        const used = new Set(this.state.nodes.map((n) => `${n.x}_${n.y}`));
        const wantSolar = this.tool === "pv" || this.overlayMode === "solar";
        const bestTile = this.state.tiles
          .flat()
          .filter((t) => !t.is_river && t.biome !== "urban" && !used.has(`${t.x}_${t.y}`) && t.slope_deg <= (wantSolar ? 22 : 36))
          .sort((a, b) => (wantSolar ? b.solar_mult - a.solar_mult : b.wind_mult - a.wind_mult))[0];
        if (bestTile) {
          const wp = this.gridToWorld(bestTile.x + 0.5, bestTile.y + 0.5, null, 0.45);
          const sp = this.worldToScreen(wp);
          const lbl = wantSolar
            ? `⭐ 推荐黄金阳坡 (+¥20万暴击)`
            : `⭐ 推荐黄金风口 ${bestTile.wind_mult.toFixed(2)}x (+¥25万)`;
          this._drawBouncingArrowTag(ctx, sp, lbl, "#fde047", "rgba(120,53,15,0.94)");
        }
      }
    } else if (mission.id === "m3_loss") {
      const hotLine = [...this.state.lines]
        .filter((l) => !l.tripped)
        .sort((a, b) => (b.loss_kw || 0) - (a.loss_kw || 0))[0];
      if (hotLine && this.lineObjs[hotLine.id]) {
        const sp = this.worldToScreen(this.lineObjs[hotLine.id].curve.getPoint(0.5));
        this._drawBouncingArrowTag(ctx, sp, `🔥 点选 ${hotLine.id} 升压/分裂降损`, "#fb923c", "rgba(124,45,18,0.94)");
      }
    }
  }

  _drawSiteHoverTooltip(ctx) {
    if (this.isTouchActive) return;
    const tile = this.state.tiles[this.hoverTile.y][this.hoverTile.x];
    const aspectTxt = tile.aspect_south > 0.2 ? "向阳南坡" : tile.aspect_south < -0.2 ? "背阴北坡" : "平缓/东西坡";

    const line1 = `海拔 ${tile.elevation_m.toFixed(0)}m · 坡度 ${tile.slope_deg.toFixed(1)}° · ${tile.is_river ? "河道峡谷" : aspectTxt}`;
    let line2 = "";
    let accent = "#22d3ee";

    if (tile.is_river) {
      const kwEst = Math.round(220 * tile.hydro_mult);
      line2 = `💧 水头落差 ΔH=${tile.head_m.toFixed(0)}m · 水电潜力 ${kwEst}kW ${tile.head_m >= 38 ? "★黄金坝址" : ""}`;
      accent = tile.head_m >= 38 ? "#fde047" : "#38bdf8";
    } else if (this.tool === "wind" || this.overlayMode === "wind") {
      const eff = Math.round(Math.min(260, Math.pow(tile.wind_mult, 2.4) * 100));
      line2 = `🌀 风速放大 ${tile.wind_mult.toFixed(2)}x · 风能效率 ${eff}% ${tile.wind_mult >= 1.25 ? "★极佳风口" : ""}`;
      accent = tile.wind_mult >= 1.25 ? "#34d399" : "#94a3b8";
    } else if (this.tool === "pv" || this.overlayMode === "solar") {
      line2 = `☀️ 坡向光照效率 ${Math.round(tile.solar_mult * 100)}% ${tile.solar_mult >= 1.12 ? "★向阳优选" : ""}`;
      accent = tile.solar_mult >= 1.12 ? "#fde047" : "#94a3b8";
    } else {
      line2 = `风速 ${tile.wind_mult.toFixed(2)}x | 光照 ${Math.round(tile.solar_mult * 100)}% | 造价 ${tile.cost_mult.toFixed(2)}x`;
    }

    if (this.tool === "demolish") {
      const n = this._getNodeAt(tile.x, tile.y);
      if (n && this.state.catalog[n.btype].category === "load") {
        accent = "#fca5a5";
        line2 = "⛔ 城市用电负荷区不可拆除（仅可管理电源与线路）";
      } else if (n && this.state.app_mode === "game") {
        accent = "#fcd34d";
        line2 = `🗑 拆除「${n.label}」可按 70% 折旧回收 ¥${(n.capex_wan * 0.7).toFixed(1)}万`;
      }
    } else if (this.tool !== "inspect" && this.tool !== "line") {
      const meta = this.state.catalog[this.tool];
      if (!this._isToolValidOnTile(this.tool, tile)) {
        accent = "#fca5a5";
        if ((this.tool === "hydro" || this.tool === "pumped_hydro") && !tile.is_river) line2 = `⛔ ${meta.name}只能建在蓝色河道格上`;
        else if (this.tool === "pumped_hydro" && tile.head_m < (meta.min_head_m || 22)) line2 = `⛔ 水头仅 ${tile.head_m.toFixed(1)}m，抽水蓄能需高落差 ΔH ≥ 22m`;
        else if (this.tool !== "hydro" && this.tool !== "pumped_hydro" && tile.is_river) line2 = "⛔ 河道格仅支持建造水电站或抽水蓄能";
        else if (meta && tile.slope_deg > meta.max_slope) line2 = `⛔ 坡度 ${tile.slope_deg}° 过陡（${meta.name}上限 ${meta.max_slope}°）`;
        else line2 = "⛔ 该地块已有建筑";
      } else if (meta) {
        const capex = Math.round(meta.capex_wan * tile.cost_mult);
        const isGame = this.state.app_mode === "game" && this.state.game;
        if (isGame && capex > this.state.game.cash_wan) {
          accent = "#fca5a5";
          line2 += ` · 造价 ¥${capex}万 (资金不足!)`;
        } else {
          line2 += ` · 造价 ¥${capex}万`;
          if (meta.upgrade && meta.upgrade.expand_on_upgrade) {
            const expPrev = this._findLocalExpansionPreview(this.tool, tile.x, tile.y);
            if (expPrev) {
              line2 += ` · 📐已预留Lv.2扩建位`;
            } else {
              accent = "#fbbf24";
              line2 += ` · ⚠周边窄,后续Lv.2恐无地扩建`;
            }
          }
        }
      }
    }

    ctx.save();
    ctx.font = "600 11px Consolas, Microsoft YaHei, sans-serif";
    const boxW = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 20;
    const boxH = 42;
    let bx = this.mouseScreen.x + 16;
    let by = this.mouseScreen.y - 52;
    if (bx + boxW > this.w - 290) bx = this.mouseScreen.x - boxW - 14;
    if (by < 10) by = this.mouseScreen.y + 18;

    ctx.fillStyle = "rgba(6, 12, 26, 0.92)";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(line1, bx + 10, by + 16);
    ctx.fillStyle = accent;
    ctx.fillText(line2, bx + 10, by + 33);
    ctx.restore();
  }

  _loop(ts) {
    const dt = Math.min(0.08, Math.max(0.001, (ts - this._lastFrameTs) * 0.001));
    this._lastFrameTs = ts;
    this.animTime = ts * 0.001;

    if (this.state) {
      // 平滑特写飞行运镜 (Ease-Out Cubic，与 rAF 时间轴同步，低帧率不拖慢且首帧无跳变)
      if (this._camAnim) {
        if (this._camAnim.startTs === null) this._camAnim.startTs = ts;
        const elapsed = (ts - this._camAnim.startTs) * 0.001;
        const raw = Math.max(0, Math.min(1, elapsed / this._camAnim.dur));
        const ease = 1 - Math.pow(1 - raw, 3);
        this.camTarget.lerpVectors(this._camAnim.fromTarget, this._camAnim.toTarget, ease);
        this.camDist = this._camAnim.fromDist + (this._camAnim.toDist - this._camAnim.fromDist) * ease;
        this.camPitch = this._camAnim.fromPitch + (this._camAnim.toPitch - this._camAnim.fromPitch) * ease;
        this._updateCameraTransform();
        if (raw >= 1) this._camAnim = null;
      }
      if (this.focusReticle) {
        this.focusReticle.life -= dt;
        if (this.focusReticle.life <= 0) this.focusReticle = null;
      }
      this._updateDayNightAndAtmosphere();
      this._updateDynamicEntities(dt);
      this.renderer.render(this.scene, this.camera);
      this._draw2DOverlayLabels();
    }
    requestAnimationFrame((t) => this._loop(t));
  }
}

window.IsoCityEngine = IsoCityEngine;
