/**
 * GridCity · 3D 设施精模三风格对比展厅 (纯程序化 Three.js，零外部贴图/GLB 依赖)
 * --------------------------------------------------------------------------
 * 风格 A：写实微缩工业 PBR + Canvas 动态贴图 (参考 simcity-threejs-clone / ntpc-singrauli-sim)
 * 风格 B：微缩建筑沙盘 + EdgesGeometry 线稿描边 (参考 educlopez/diorama / toon-shader)
 * 风格 C：工业数字孪生科技风 + 金属绕组/功能发光条 (参考 threejs-factory-demo)
 */

(function () {
  "use strict";

  const STYLES = [
    { id: "A", label: "风格 A · 写实微缩工业 PBR", short: "A · 写实PBR", color: "#fbbf24", z: -2.9 },
    { id: "B", label: "风格 B · 微缩沙盘描边", short: "B · 沙盘描边", color: "#34d399", z: 0.0 },
    { id: "C", label: "风格 C · 数字孪生科技", short: "C · 数字孪生", color: "#22d3ee", z: 2.9 },
  ];

  const FACILITIES = [
    { id: "substation", name: "变电站", sub: "龙门构架·散热片主变", isLoad: false },
    { id: "capacitor", name: "并联电容器", sub: "户外电容塔组·无功+Q", isLoad: false },
    { id: "reactor", name: "并联电抗器", sub: "三柱干式空心线圈·-Q", isLoad: false },
    { id: "hospital", name: "市第一医院", sub: "红十字·停机坪·一级负荷", isLoad: true },
    { id: "gt", name: "燃气电厂", sub: "余热锅炉·红白警示烟囱", isLoad: false },
    { id: "bess", name: "电化学储能", sub: "集装箱阵列·SOC灯条", isLoad: false },
    { id: "factory", name: "工业区工厂", sub: "锯齿厂房·料仓·新增负荷", isLoad: true },
    { id: "residential", name: "居民小区", sub: "错层公寓·庭院·新增负荷", isLoad: true },
  ];

  const COL_STEP = 2.65;
  function colX(idx) {
    return (idx - (FACILITIES.length - 1) * 0.5) * COL_STEP;
  }

  // ==================== 1. Canvas 程序化 PBR 纹理工厂 ====================
  const TexCache = {};
  function makeCanvasTex(key, w, h, drawFn, repeatX = 1, repeatY = 1) {
    if (TexCache[key]) return TexCache[key];
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    drawFn(ctx, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 4;
    TexCache[key] = tex;
    return tex;
  }

  function getTextures() {
    return {
      // 集装箱波纹钢板
      corrugated: makeCanvasTex("corrugated", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, 0, w, h);
        for (let x = 0; x < w; x += 12) {
          ctx.fillStyle = "#cbd5e1";
          ctx.fillRect(x, 0, 5, h);
          ctx.fillStyle = "#f8fafc";
          ctx.fillRect(x + 5, 0, 2, h);
          ctx.fillStyle = "#94a3b8";
          ctx.fillRect(x + 10, 0, 2, h);
        }
        ctx.strokeStyle = "rgba(15,23,42,0.22)";
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, w - 4, h - 4);
      }),
      // 工业红白航空警示烟囱
      chimneyStripe: makeCanvasTex("chimneyStripe", 64, 128, (ctx, w, h) => {
        const bands = 6;
        const bh = h / bands;
        for (let i = 0; i < bands; i++) {
          ctx.fillStyle = i % 2 === 0 ? "#dc2626" : "#f1f5f9";
          ctx.fillRect(0, i * bh, w, bh + 1);
          ctx.fillStyle = "rgba(0,0,0,0.08)";
          ctx.fillRect(0, i * bh, w, 3);
        }
      }),
      // 医院外立面窗格
      hospitalWin: makeCanvasTex("hospitalWin", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#cbd5e1";
        for (let y = 0; y < h; y += 32) ctx.fillRect(0, y, w, 4);
        for (let y = 8; y < h; y += 32) {
          for (let x = 8; x < w; x += 24) {
            ctx.fillStyle = "#38bdf8";
            ctx.fillRect(x, y, 16, 16);
            ctx.fillStyle = "#bae6fd";
            ctx.fillRect(x + 2, y + 2, 5, 12);
          }
        }
      }),
      // 医院屋顶直升机停机坪 + 红十字
      helipad: makeCanvasTex("helipad", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#475569";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, 48, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#f8fafc";
        ctx.font = "900 58px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("H", w / 2, h / 2 + 3);
      }),
      // 居民楼暖光立面窗格
      resFacade: makeCanvasTex("resFacade", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#e7d8c5";
        ctx.fillRect(0, 0, w, h);
        for (let row = 0; row < 4; row++) {
          ctx.fillStyle = "#d4bfa6";
          ctx.fillRect(0, row * 32 + 26, w, 4);
          for (let col = 0; col < 4; col++) {
            ctx.fillStyle = "#334155";
            ctx.fillRect(col * 32 + 6, row * 32 + 6, 20, 18);
            ctx.fillStyle = (row + col) % 3 === 0 ? "#fde68a" : "#64748b";
            ctx.fillRect(col * 32 + 8, row * 32 + 8, 16, 14);
          }
        }
      }),
      // 工厂锯齿厂房金属立面
      factoryWall: makeCanvasTex("factoryWall", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#94a3b8";
        ctx.fillRect(0, 0, w, h);
        for (let x = 0; x < w; x += 8) {
          ctx.fillStyle = x % 16 === 0 ? "#7c8ea3" : "#a3b3c6";
          ctx.fillRect(x, 0, 4, h);
        }
        // 高窗带
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(0, 22, w, 24);
        for (let x = 6; x < w; x += 20) {
          ctx.fillStyle = "#93c5fd";
          ctx.fillRect(x, 26, 14, 16);
        }
        // 底部安全黄黑斑马线
        ctx.fillStyle = "#f59e0b";
        ctx.fillRect(0, h - 14, w, 14);
        ctx.fillStyle = "#0f172a";
        for (let x = -16; x < w + 16; x += 20) {
          ctx.beginPath();
          ctx.moveTo(x, h);
          ctx.lineTo(x + 10, h);
          ctx.lineTo(x + 18, h - 14);
          ctx.lineTo(x + 8, h - 14);
          ctx.closePath();
          ctx.fill();
        }
      }),
      // 水泥混凝土地坪纹理
      concretePad: makeCanvasTex("concretePad", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#64748b";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "rgba(15,23,42,0.35)";
        ctx.lineWidth = 3;
        ctx.strokeRect(4, 4, w - 8, h - 8);
        ctx.strokeStyle = "rgba(255,255,255,0.12)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(w / 2, 4); ctx.lineTo(w / 2, h - 4);
        ctx.moveTo(4, h / 2); ctx.lineTo(w - 4, h / 2);
        ctx.stroke();
      }),
      // 电抗器空心线圈纹理
      coilWrap: makeCanvasTex("coilWrap", 64, 128, (ctx, w, h) => {
        ctx.fillStyle = "#b45309";
        ctx.fillRect(0, 0, w, h);
        for (let y = 0; y < h; y += 8) {
          ctx.fillStyle = "#d97706";
          ctx.fillRect(0, y, w, 4);
          ctx.fillStyle = "#78350f";
          ctx.fillRect(0, y + 6, w, 2);
        }
      }),
      // 数字孪生科技面板网格
      cyberGrid: makeCanvasTex("cyberGrid", 128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "rgba(34,211,238,0.28)";
        ctx.lineWidth = 2;
        for (let i = 0; i <= w; i += 32) {
          ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, h); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(w, i); ctx.stroke();
        }
        ctx.strokeStyle = "rgba(34,211,238,0.65)";
        ctx.lineWidth = 4;
        ctx.strokeRect(3, 3, w - 6, h - 6);
      }),
    };
  }

  // ==================== 2. 风格化材质工具（A / B / C 核心视觉差异） ====================
  function createStyleKit(styleId, tex) {
    const isA = styleId === "A";
    const isB = styleId === "B";
    const isC = styleId === "C";

    const outlineMat = new THREE.LineBasicMaterial({
      color: isB ? 0x1e293b : 0x38bdf8,
      transparent: true,
      opacity: isB ? 0.78 : 0.45,
    });

    function addPart(parent, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, addEdge = true) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, rz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      // 风格 B 核心特色：EdgesGeometry 细腻建筑轮廓描边；风格 C 仅对主结构加极细青色科技线
      if (addEdge && (isB || (isC && geo.type === "BoxGeometry"))) {
        const edges = new THREE.EdgesGeometry(geo, isB ? 24 : 35);
        const line = new THREE.LineSegments(edges, outlineMat);
        mesh.add(line);
      }
      return mesh;
    }

    function matStd(color, opts = {}) {
      const cfg = Object.assign({
        color,
        roughness: isA ? 0.68 : isB ? 0.84 : 0.34,
        metalness: isA ? 0.22 : isB ? 0.04 : 0.62,
        flatShading: isB,
      }, opts);
      return new THREE.MeshStandardMaterial(cfg);
    }

    // 统一风格底座（混凝土实景 vs 沙盘草坪石缘 vs 科技电路基台）
    function buildBasePlinth(parent, isLoad) {
      if (isA) {
        addPart(
          parent,
          new THREE.BoxGeometry(1.78, 0.16, 1.78),
          matStd(isLoad ? 0x94a3b8 : 0x7c8ea3, { map: tex.concretePad, roughness: 0.9, metalness: 0.05 }),
          0, 0.08, 0, 0, 0, 0, false
        );
        // 灰色石基缘
        addPart(parent, new THREE.BoxGeometry(1.86, 0.08, 1.86), matStd(0x475569, { roughness: 0.95 }), 0, 0.04, 0, 0, 0, 0, false);
      } else if (isB) {
        // 风格 B：奶油石色建筑底台 + 柔和草地嵌边
        addPart(parent, new THREE.BoxGeometry(1.84, 0.14, 1.84), matStd(0xe2e8f0, { roughness: 0.88 }), 0, 0.07, 0);
        addPart(parent, new THREE.BoxGeometry(1.70, 0.04, 1.70), matStd(isLoad ? 0x86efac : 0xcbd5e1, { roughness: 0.9 }), 0, 0.15, 0, 0, 0, 0, false);
      } else {
        // 风格 C：深色阳极基座 + 青色/琥珀回路边框
        addPart(
          parent,
          new THREE.BoxGeometry(1.82, 0.16, 1.82),
          matStd(0x1e293b, { map: tex.cyberGrid, roughness: 0.4, metalness: 0.7 }),
          0, 0.08, 0, 0, 0, 0, false
        );
        const rimCol = isLoad ? 0x38bdf8 : 0x22d3ee;
        const rimMat = new THREE.MeshBasicMaterial({ color: rimCol, transparent: true, opacity: 0.72 });
        const rim = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.03, 1.86), rimMat);
        rim.position.y = 0.02;
        parent.add(rim);
      }
    }

    // 简易小绿植（风格 B 沙盘点缀 & 居民/医院庭院）
    function addMiniTree(parent, x, z, scale = 1.0) {
      const trunk = matStd(isC ? 0x334155 : 0x78350f, { roughness: 0.9 });
      const leaf = matStd(isC ? 0x0d9488 : isB ? 0x22c55e : 0x15803d, { roughness: 0.85 });
      addPart(parent, new THREE.CylinderGeometry(0.03 * scale, 0.04 * scale, 0.14 * scale, 6), trunk, x, 0.22 * scale, z, 0, 0, 0, false);
      addPart(parent, new THREE.ConeGeometry(0.11 * scale, 0.28 * scale, 6), leaf, x, 0.38 * scale, z, 0, 0, 0, isB);
    }

    // 变电站/厂区围栏角柱
    function addPerimeterFence(parent, half = 0.82) {
      const fMat = matStd(isC ? 0x38bdf8 : isB ? 0x64748b : 0x94a3b8, { roughness: 0.5, metalness: 0.5 });
      const posts = [[-half, -half], [half, -half], [half, half], [-half, half]];
      posts.forEach(([px, pz]) => {
        addPart(parent, new THREE.BoxGeometry(0.04, 0.16, 0.04), fMat, px, 0.24, pz, 0, 0, 0, false);
      });
      // 四周低矮横栏
      addPart(parent, new THREE.BoxGeometry(half * 2, 0.025, 0.025), fMat, 0, 0.29, -half, 0, 0, 0, false);
      addPart(parent, new THREE.BoxGeometry(half * 2, 0.025, 0.025), fMat, 0, 0.29, half, 0, 0, 0, false);
      addPart(parent, new THREE.BoxGeometry(0.025, 0.025, half * 2), fMat, -half, 0.29, 0, 0, 0, 0, false);
      addPart(parent, new THREE.BoxGeometry(0.025, 0.025, half * 2), fMat, half, 0.29, 0, 0, 0, 0, false);
    }

    return { isA, isB, isC, addPart, matStd, buildBasePlinth, addMiniTree, addPerimeterFence };
  }

  // ==================== 3. 8 类精细电力/城市设施构建函数 ====================
  function buildFacilityModel(facId, styleId, level, tex) {
    const grp = new THREE.Group();
    const kit = createStyleKit(styleId, tex);
    const { isA, isB, isC, addPart, matStd, buildBasePlinth, addMiniTree, addPerimeterFence } = kit;
    const isLv2 = level >= 2;
    const facMeta = FACILITIES.find((f) => f.id === facId);

    // 收集可随昼夜/停电响应的动态材质与动效件
    const animRefs = {
      winMats: [],
      emissiveMats: [],
      beacons: [],
      pulseRings: [],
      smokeAnchors: [],
      isLoad: facMeta.isLoad,
    };

    buildBasePlinth(grp, facMeta.isLoad);

    // ------------------------------------------------------------------
    // 1. 变电站 (Substation): 高压龙门构架 + 瓷瓶绝缘子 + 散热片主变 + 继保室
    // ------------------------------------------------------------------
    if (facId === "substation") {
      addPerimeterFence(grp, 0.82);
      const steelCol = isC ? 0x64748b : isB ? 0x94a3b8 : 0xb0bec5;
      const steelMat = matStd(steelCol, { metalness: isB ? 0.1 : 0.65, roughness: isB ? 0.7 : 0.35 });
      const txCol = isC ? 0x1e3a5f : isB ? 0x3b82f6 : 0x52657a;
      const txMat = matStd(txCol, { metalness: isB ? 0.1 : 0.55, roughness: 0.45 });
      const finMat = matStd(isC ? 0x0ea5e9 : 0x334155, { metalness: 0.6, roughness: 0.4 });
      const porcMat = matStd(isC ? 0xe0f2fe : 0xf8fafc, { roughness: 0.25, metalness: 0.1 });
      const copperMat = matStd(isC ? 0xf59e0b : 0xb45309, { metalness: 0.75, roughness: 0.3 });
      const houseMat = matStd(isC ? 0x1e293b : isB ? 0xf8fafc : 0xdbeafe, { roughness: 0.72 });

      // A. 高压门型龙门构架 (HV Gantry)
      const gantryZs = isLv2 ? [-0.52, -0.14] : [-0.46];
      gantryZs.forEach((gz) => {
        [-0.62, 0, 0.62].forEach((gx) => {
          addPart(grp, new THREE.BoxGeometry(0.065, 0.88, 0.065), steelMat, gx, 0.60, gz);
        });
        addPart(grp, new THREE.BoxGeometry(1.36, 0.06, 0.07), steelMat, 0, 1.00, gz);
        // 顶部避雷针尖
        [-0.62, 0.62].forEach((gx) => {
          addPart(grp, new THREE.CylinderGeometry(0.008, 0.02, 0.24, 6), steelMat, gx, 1.15, gz, 0, 0, 0, false);
        });
        // 3 相白色悬式瓷瓶绝缘子
        [-0.38, -0.18, 0.22, 0.42].forEach((ix) => {
          addPart(grp, new THREE.CylinderGeometry(0.032, 0.032, 0.16, 8), porcMat, ix, 0.90, gz, 0, 0, 0, false);
        });
      });

      // B. 主变压器（Lv.1 单主变，Lv.2 双主变并列 + 跨接母线桥！）
      const buildMainTransformer = (txX, txZ) => {
        // 主变本体油箱
        addPart(grp, new THREE.BoxGeometry(0.52, 0.44, 0.36), txMat, txX, 0.38, txZ);
        // 两侧散热片阵列 (Radiator Fins)
        for (let k = -2; k <= 2; k++) {
          addPart(grp, new THREE.BoxGeometry(0.03, 0.34, 0.44), finMat, txX + k * 0.095, 0.36, txZ, 0, 0, 0, false);
        }
        // 顶部圆柱形油枕 (Oil Conservator Tank)
        addPart(grp, new THREE.CylinderGeometry(0.075, 0.075, 0.38, 12), txMat, txX, 0.69, txZ - 0.06, 0, 0, Math.PI / 2);
        // 3 相斜插陶瓷高压套管 (HV Bushings)
        [-0.14, 0, 0.14].forEach((bx) => {
          addPart(grp, new THREE.CylinderGeometry(0.022, 0.032, 0.24, 8), porcMat, txX + bx, 0.70, txZ + 0.08, 0.24, 0, 0, false);
          addPart(grp, new THREE.SphereGeometry(0.028, 8, 8), copperMat, txX + bx, 0.82, txZ + 0.11, 0, 0, 0, false);
        });
      };

      if (isLv2) {
        buildMainTransformer(-0.34, 0.36);
        buildMainTransformer(0.36, 0.36);
        // Lv.2 高架铜母线桥
        addPart(grp, new THREE.BoxGeometry(0.85, 0.03, 0.04), copperMat, 0.01, 0.85, 0.45, 0, 0, 0, false);
      } else {
        buildMainTransformer(-0.22, 0.28);
      }

      // C. 继电保护控制室 (GIS Relay House)
      if (!isLv2) {
        addPart(grp, new THREE.BoxGeometry(0.52, 0.36, 0.48), houseMat, 0.44, 0.34, 0.32);
        addPart(grp, new THREE.BoxGeometry(0.56, 0.04, 0.52), matStd(isC ? 0x0ea5e9 : 0x475569), 0.44, 0.54, 0.32);
        const wMat = matStd(0x38bdf8, { emissive: 0x0ea5e9, emissiveIntensity: 0.45, roughness: 0.2 });
        animRefs.emissiveMats.push({ mat: wMat, day: 0.25, night: 1.1 });
        addPart(grp, new THREE.BoxGeometry(0.32, 0.12, 0.02), wMat, 0.44, 0.38, 0.57, 0, 0, 0, false);
      } else {
        // Lv.2 继保室移至后侧升级双层 GIS 舱
        addPart(grp, new THREE.BoxGeometry(0.46, 0.48, 0.32), houseMat, 0.46, 0.40, -0.58);
      }

      // 状态指示灯条（风格 C 更醒目）
      const ledMat = matStd(0x22d3ee, { emissive: 0x22d3ee, emissiveIntensity: isC ? 1.1 : 0.45 });
      animRefs.emissiveMats.push({ mat: ledMat, day: isC ? 0.95 : 0.35, night: 1.4 });
      addPart(grp, new THREE.BoxGeometry(0.44, 0.035, 0.035), ledMat, isLv2 ? -0.34 : -0.22, 0.56, isLv2 ? 0.55 : 0.47, 0, 0, 0, false);
    }

    // ------------------------------------------------------------------
    // 2. 并联电容器 (Capacitor Bank): 户外蓝色高压电容塔组 + 跌落开关 + 档位灯
    // ------------------------------------------------------------------
    else if (facId === "capacitor") {
      addPerimeterFence(grp, 0.80);
      const frameMat = matStd(isC ? 0x475569 : isB ? 0x94a3b8 : 0xcbd5e1, { metalness: isB ? 0.15 : 0.65, roughness: 0.4 });
      const canCol = isC ? 0x0284c7 : isB ? 0x38bdf8 : 0x0ea5e9;
      const canMat = matStd(canCol, { roughness: 0.35, metalness: isB ? 0.12 : 0.45 });
      const porcMat = matStd(0xf8fafc, { roughness: 0.25 });

      const buildCapRack = (rz, tiers) => {
        // 四角支撑绝缘钢架
        const h = tiers === 2 ? 0.68 : 0.38;
        [[-0.58, -0.22], [0.58, -0.22], [-0.58, 0.22], [0.58, 0.22]].forEach(([px, pz]) => {
          addPart(grp, new THREE.BoxGeometry(0.045, h, 0.045), frameMat, px, 0.16 + h / 2, rz + pz, 0, 0, 0, false);
        });
        for (let t = 0; t < tiers; t++) {
          const baseY = 0.30 + t * 0.34;
          addPart(grp, new THREE.BoxGeometry(1.24, 0.035, 0.48), frameMat, 0, baseY - 0.06, rz);
          // 5 台并排矩形高压电容器单元箱
          for (let i = -2; i <= 2; i++) {
            const cx = i * 0.22;
            addPart(grp, new THREE.BoxGeometry(0.16, 0.22, 0.34), canMat, cx, baseY + 0.07, rz);
            // 顶部白色双瓷套管
            addPart(grp, new THREE.CylinderGeometry(0.016, 0.02, 0.09, 6), porcMat, cx, baseY + 0.21, rz - 0.07, 0, 0, 0, false);
            addPart(grp, new THREE.CylinderGeometry(0.016, 0.02, 0.09, 6), porcMat, cx, baseY + 0.21, rz + 0.07, 0, 0, 0, false);
          }
        }
      };

      buildCapRack(-0.28, isLv2 ? 2 : 1);
      buildCapRack(0.32, isLv2 ? 2 : 1);

      // 中央 3 档青色投切状态灯柱（清晰标识容性 +Q 档位）
      const ledMat = matStd(0x22d3ee, { emissive: 0x06b6d4, emissiveIntensity: isC ? 1.25 : 0.7 });
      animRefs.emissiveMats.push({ mat: ledMat, day: isC ? 1.1 : 0.6, night: 1.5 });
      [-0.36, 0, 0.36].forEach((lx) => {
        addPart(grp, new THREE.BoxGeometry(0.24, 0.045, 0.08), ledMat, lx, 0.20, 0.02, 0, 0, 0, false);
      });
    }

    // ------------------------------------------------------------------
    // 3. 并联电抗器 (Shunt Reactor): 三柱竖立干式空心线圈 + 星形铝臂 + 紫光磁环
    //    (一眼与方盒型电容器彻底区分！)
    // ------------------------------------------------------------------
    else if (facId === "reactor") {
      addPerimeterFence(grp, 0.80);
      const porcMat = matStd(0xf8fafc, { roughness: 0.24, metalness: 0.08 });
      const alumMat = matStd(isC ? 0x94a3b8 : 0xe2e8f0, { metalness: isB ? 0.18 : 0.72, roughness: 0.3 });
      const coilMat = isA
        ? matStd(0xd97706, { map: tex.coilWrap, roughness: 0.42, metalness: 0.45 })
        : isB
        ? matStd(0x8b5cf6, { roughness: 0.72, metalness: 0.08 })
        : matStd(0xa855f7, { emissive: 0x6b21a8, emissiveIntensity: 0.42, roughness: 0.3, metalness: 0.75 });

      const coilXs = [-0.46, 0, 0.46];
      const pedH = isLv2 ? 0.34 : 0.22;
      const coilH = isLv2 ? 0.62 : 0.48;
      const coilR = isLv2 ? 0.19 : 0.17;

      coilXs.forEach((cx) => {
        // 底部 3 根白色支柱绝缘瓷瓶
        for (let a = 0; a < 3; a++) {
          const ang = (a / 3) * Math.PI * 2;
          addPart(
            grp,
            new THREE.CylinderGeometry(0.024, 0.032, pedH, 8),
            porcMat,
            cx + Math.cos(ang) * 0.11,
            0.16 + pedH / 2,
            Math.sin(ang) * 0.11,
            0, 0, 0, false
          );
        }
        // 核心特征：大型圆柱形干式空心电抗器线圈筒！
        const cy = 0.16 + pedH + coilH / 2;
        addPart(grp, new THREE.CylinderGeometry(coilR, coilR, coilH, 16, 1, false), coilMat, cx, cy, 0);
        // 外部水平缠绕箍环（强化线圈绕组视觉）
        const ringCount = isLv2 ? 5 : 4;
        for (let r = 0; r < ringCount; r++) {
          const ry = 0.16 + pedH + 0.06 + (r / (ringCount - 1)) * (coilH - 0.12);
          addPart(grp, new THREE.TorusGeometry(coilR + 0.008, 0.014, 6, 18), alumMat, cx, ry, 0, Math.PI / 2, 0, 0, false);
        }
        // 顶部星形铝制防雨星臂 (Spider Arms)
        const topY = 0.16 + pedH + coilH + 0.03;
        addPart(grp, new THREE.BoxGeometry(coilR * 2.15, 0.03, 0.04), alumMat, cx, topY, 0, 0, 0, 0, false);
        addPart(grp, new THREE.BoxGeometry(coilR * 2.15, 0.03, 0.04), alumMat, cx, topY, 0, 0, Math.PI / 3, 0, false);
        addPart(grp, new THREE.BoxGeometry(coilR * 2.15, 0.03, 0.04), alumMat, cx, topY, 0, 0, -Math.PI / 3, 0, false);
        addPart(grp, new THREE.CylinderGeometry(0.05, 0.05, 0.06, 10), alumMat, cx, topY + 0.03, 0, 0, 0, 0, false);

        // 动态感性紫色电磁脉冲光环
        const magMat = new THREE.MeshBasicMaterial({
          color: 0xc084fc,
          transparent: true,
          opacity: isC ? 0.78 : 0.42,
          side: THREE.DoubleSide,
        });
        const magRing = new THREE.Mesh(new THREE.RingGeometry(coilR + 0.02, coilR + 0.065, 20), magMat);
        magRing.rotation.x = -Math.PI / 2;
        magRing.position.set(cx, cy, 0);
        grp.add(magRing);
        animRefs.pulseRings.push({ mesh: magRing, baseY: cy, phase: cx * 3 });
      });

      // Lv.2 高压声学隔栅门架
      if (isLv2) {
        addPart(grp, new THREE.BoxGeometry(1.38, 0.04, 0.05), alumMat, 0, 0.16 + pedH + coilH + 0.16, -0.34);
        [-0.66, 0.66].forEach((px) => {
          addPart(grp, new THREE.BoxGeometry(0.045, pedH + coilH + 0.18, 0.045), alumMat, px, 0.16 + (pedH + coilH + 0.18) / 2, -0.34);
        });
      }
    }

    // ------------------------------------------------------------------
    // 4. 市第一医院 (City Hospital): 洁白 L 型急诊住院楼 + 红十字 + 屋顶停机坪 H
    // ------------------------------------------------------------------
    else if (facId === "hospital") {
      const wallCol = isC ? 0x1e293b : isB ? 0xf8fafc : 0xf1f5f9;
      const wallMat = isA
        ? matStd(0xffffff, { map: tex.hospitalWin, roughness: 0.55 })
        : matStd(wallCol, { roughness: isB ? 0.8 : 0.35 });
      const roofMat = matStd(isC ? 0x0f172a : isB ? 0xe2e8f0 : 0xcbd5e1, { roughness: 0.78 });
      const redMat = matStd(0xef4444, { emissive: 0xdc2626, emissiveIntensity: isC ? 0.85 : 0.32, roughness: 0.35 });
      const winMat = matStd(isC ? 0x38bdf8 : 0xbae6fd, {
        emissive: isC ? 0x0284c7 : 0x7dd3fc,
        emissiveIntensity: 0.25,
        roughness: 0.18,
      });
      animRefs.winMats.push({ mat: winMat, dayColor: isC ? 0x38bdf8 : 0xbae6fd, nightEmissive: 0x38bdf8, nightInt: 1.05 });

      // 主住院大楼
      const mainH = isLv2 ? 1.18 : 0.92;
      addPart(grp, new THREE.BoxGeometry(1.22, mainH, 0.66), wallMat, 0, 0.16 + mainH / 2, -0.22);
      addPart(grp, new THREE.BoxGeometry(1.28, 0.06, 0.72), roofMat, 0, 0.16 + mainH + 0.03, -0.22);

      // 风格 B/C 清晰立体水平玻璃幕墙带
      if (!isA) {
        const floors = isLv2 ? 4 : 3;
        for (let f = 0; f < floors; f++) {
          const fy = 0.34 + f * 0.24;
          addPart(grp, new THREE.BoxGeometry(1.24, 0.10, 0.68), winMat, 0, fy, -0.22, 0, 0, 0, false);
        }
      }

      // 前伸急诊门诊裙楼 + 入口雨棚
      addPart(grp, new THREE.BoxGeometry(0.84, 0.44, 0.56), wallMat, -0.18, 0.38, 0.36);
      addPart(grp, new THREE.BoxGeometry(0.46, 0.06, 0.26), matStd(isC ? 0x0284c7 : 0x38bdf8), -0.18, 0.44, 0.72);
      // 门诊发光大门
      addPart(grp, new THREE.BoxGeometry(0.32, 0.24, 0.03), winMat, -0.18, 0.28, 0.65, 0, 0, 0, false);

      // Lv.2 扩建外科副楼
      if (isLv2) {
        addPart(grp, new THREE.BoxGeometry(0.46, 0.72, 0.56), wallMat, 0.50, 0.52, 0.36);
        addPart(grp, new THREE.BoxGeometry(0.48, 0.09, 0.58), winMat, 0.50, 0.68, 0.36, 0, 0, 0, false);
      } else {
        addMiniTree(grp, 0.56, 0.48, 0.95);
        addMiniTree(grp, 0.66, 0.22, 0.8);
      }

      // 标志性鲜红立体十字（正面 + 屋顶双重醒目标识！）
      const crossY = 0.16 + mainH - 0.16;
      addPart(grp, new THREE.BoxGeometry(0.26, 0.08, 0.05), redMat, 0, crossY, 0.12, 0, 0, 0, false);
      addPart(grp, new THREE.BoxGeometry(0.08, 0.26, 0.05), redMat, 0, crossY, 0.12, 0, 0, 0, false);
      // 屋顶停机坪 H (圆盘)
      const padMat = isA
        ? matStd(0xffffff, { map: tex.helipad, roughness: 0.7 })
        : matStd(isC ? 0x0f172a : 0x475569, { roughness: 0.75 });
      addPart(grp, new THREE.CylinderGeometry(0.25, 0.26, 0.04, 20), padMat, -0.32, 0.16 + mainH + 0.08, -0.22, 0, 0, 0, false);
      if (!isA) {
        const hMat = matStd(0xfacc15, { emissive: 0xf59e0b, emissiveIntensity: 0.4 });
        addPart(grp, new THREE.BoxGeometry(0.04, 0.02, 0.22), hMat, -0.40, 0.16 + mainH + 0.105, -0.22, 0, 0, 0, false);
        addPart(grp, new THREE.BoxGeometry(0.04, 0.02, 0.22), hMat, -0.24, 0.16 + mainH + 0.105, -0.22, 0, 0, 0, false);
        addPart(grp, new THREE.BoxGeometry(0.16, 0.02, 0.04), hMat, -0.32, 0.16 + mainH + 0.105, -0.22, 0, 0, 0, false);
      }
      // 屋顶红十字灯箱
      addPart(grp, new THREE.BoxGeometry(0.26, 0.05, 0.09), redMat, 0.30, 0.16 + mainH + 0.09, -0.22, 0, 0, 0, false);
      addPart(grp, new THREE.BoxGeometry(0.09, 0.05, 0.26), redMat, 0.30, 0.16 + mainH + 0.09, -0.22, 0, 0, 0, false);

      // 屋顶应急警示灯（停电时猛闪红光）
      const bMat = matStd(0xef4444, { emissive: 0xef4444, emissiveIntensity: 0.3 });
      const bMesh = addPart(grp, new THREE.SphereGeometry(0.055, 10, 10), bMat, 0.56, 0.16 + mainH + 0.12, -0.46, 0, 0, 0, false);
      animRefs.beacons.push({ mesh: bMesh, mat: bMat });
    }

    // ------------------------------------------------------------------
    // 5. 燃气电厂 (Gas Turbine): 透平主厂房 + 余热锅炉 + 双红白航空警示烟囱 + (Lv.2 冷却塔)
    // ------------------------------------------------------------------
    else if (facId === "gt") {
      const hallCol = isC ? 0x1e293b : isB ? 0xe0f2fe : 0xdbeafe;
      const hallMat = isA
        ? matStd(0xe2e8f0, { map: tex.corrugated, roughness: 0.55, metalness: 0.35 })
        : matStd(hallCol, { roughness: isB ? 0.78 : 0.36 });
      const accentMat = matStd(isC ? 0xf97316 : isB ? 0xf59e0b : 0xea580c, { roughness: 0.45 });
      const hrsgMat = matStd(isC ? 0x334155 : 0x64748b, { metalness: isB ? 0.12 : 0.55, roughness: 0.45 });

      // 燃机主厂房 + 橙色腰线
      addPart(grp, new THREE.BoxGeometry(1.18, 0.50, 0.68), hallMat, -0.10, 0.41, 0.28);
      addPart(grp, new THREE.BoxGeometry(1.20, 0.08, 0.70), accentMat, -0.10, 0.60, 0.28, 0, 0, 0, false);
      // 屋顶百叶通风脊
      addPart(grp, new THREE.BoxGeometry(0.86, 0.12, 0.24), hrsgMat, -0.10, 0.72, 0.28);
      // 进气过滤室 (Intake Air Filter House)
      addPart(grp, new THREE.BoxGeometry(0.32, 0.34, 0.44), hrsgMat, 0.58, 0.35, 0.28);

      // 余热锅炉 HRSG 模块
      addPart(grp, new THREE.BoxGeometry(0.82, 0.56, 0.42), hrsgMat, -0.22, 0.44, -0.32);

      // 双根高耸红白航空警示漆烟囱！
      const stackMat = isA
        ? matStd(0xffffff, { map: tex.chimneyStripe, roughness: 0.6 })
        : matStd(isC ? 0x475569 : 0xf1f5f9, { roughness: 0.6 });
      const stripeRed = matStd(0xdc2626, { roughness: 0.5 });

      const stackXs = isLv2 ? [-0.46, -0.12] : [-0.40, 0.04];
      stackXs.forEach((sx) => {
        addPart(grp, new THREE.CylinderGeometry(0.085, 0.125, 1.24, 14), stackMat, sx, 0.86, -0.44);
        if (!isA) {
          // 风格 B/C 用独立立体红环做航空警示带
          addPart(grp, new THREE.CylinderGeometry(0.095, 0.102, 0.14, 14), stripeRed, sx, 1.32, -0.44, 0, 0, 0, false);
          addPart(grp, new THREE.CylinderGeometry(0.106, 0.112, 0.14, 14), stripeRed, sx, 1.06, -0.44, 0, 0, 0, false);
        }
        // 顶部炽热排气口光晕
        const glowMat = matStd(0xf97316, { emissive: 0xf97316, emissiveIntensity: 0.8 });
        animRefs.emissiveMats.push({ mat: glowMat, day: 0.6, night: 1.35 });
        addPart(grp, new THREE.CylinderGeometry(0.072, 0.072, 0.04, 12), glowMat, sx, 1.48, -0.44, 0, 0, 0, false);
      });

      // Lv.2 物理形态进化：加建标志性双曲自然通风冷却塔！
      if (isLv2) {
        const ctMat = matStd(isC ? 0x334155 : isB ? 0xe2e8f0 : 0xcbd5e1, { roughness: 0.72 });
        // 双曲轮廓用双截圆台拼接
        addPart(grp, new THREE.CylinderGeometry(0.22, 0.34, 0.50, 18), ctMat, 0.48, 0.41, -0.34);
        addPart(grp, new THREE.CylinderGeometry(0.28, 0.22, 0.36, 18), ctMat, 0.48, 0.84, -0.34);
        addPart(grp, new THREE.TorusGeometry(0.28, 0.022, 8, 20), accentMat, 0.48, 1.02, -0.34, Math.PI / 2, 0, 0, false);
      }
    }

    // ------------------------------------------------------------------
    // 6. 电化学储能站 (BESS): 3 列波纹集装箱电池舱 + PCS 升压舱 + 发光 SOC 条
    // ------------------------------------------------------------------
    else if (facId === "bess") {
      addPerimeterFence(grp, 0.82);
      const boxCol = isC ? 0x1e293b : isB ? 0xf8fafc : 0xe2e8f0;
      const boxMat = isA
        ? matStd(0xf8fafc, { map: tex.corrugated, roughness: 0.5, metalness: 0.35 })
        : matStd(boxCol, { roughness: isB ? 0.75 : 0.32, metalness: isC ? 0.68 : 0.1 });
      const trimMat = matStd(isC ? 0x10b981 : isB ? 0x14b8a6 : 0x059669, { roughness: 0.4 });
      const hvacMat = matStd(isC ? 0x475569 : 0x94a3b8, { roughness: 0.55 });
      const socMat = matStd(0x34d399, { emissive: 0x10b981, emissiveIntensity: isC ? 1.35 : 0.85 });
      animRefs.emissiveMats.push({ mat: socMat, day: isC ? 1.15 : 0.75, night: 1.55 });

      const tiers = isLv2 ? 2 : 1;
      const zs = [-0.46, 0.0, 0.46];
      for (let t = 0; t < tiers; t++) {
        const cy = 0.34 + t * 0.38;
        zs.forEach((cz) => {
          // 电池集装箱本体
          addPart(grp, new THREE.BoxGeometry(0.98, 0.34, 0.32), boxMat, -0.20, cy, cz);
          // 顶部绿色环保标识条
          addPart(grp, new THREE.BoxGeometry(1.00, 0.04, 0.34), trimMat, -0.20, cy + 0.16, cz, 0, 0, 0, false);
          // 端面温控 HVAC 空调外机
          addPart(grp, new THREE.BoxGeometry(0.10, 0.24, 0.24), hvacMat, -0.73, cy, cz, 0, 0, 0, false);
          // 侧面发光 SOC 电量指示条
          addPart(grp, new THREE.BoxGeometry(0.66, 0.055, 0.025), socMat, -0.18, cy, cz + 0.165, 0, 0, 0, false);
        });
      }

      // 右侧 PCS 变流升压一体舱
      addPart(grp, new THREE.BoxGeometry(0.36, isLv2 ? 0.56 : 0.44, 1.18), matStd(isC ? 0x0f172a : 0x475569), 0.54, isLv2 ? 0.44 : 0.38, 0);
      addPart(grp, new THREE.BoxGeometry(0.03, 0.30, 0.88), socMat, 0.73, 0.42, 0, 0, 0, 0, false);

      // Lv.2 二层钢结构检修走道平台
      if (isLv2) {
        addPart(grp, new THREE.BoxGeometry(0.22, 0.03, 1.32), hvacMat, 0.33, 0.54, 0, 0, 0, 0, false);
      }
    }

    // ------------------------------------------------------------------
    // 7. 工业区工厂 (Industrial Factory — 新增负荷): 经典锯齿形厂房 + 储料罐 + 烟囱
    // ------------------------------------------------------------------
    else if (facId === "factory") {
      const wallMat = isA
        ? matStd(0xffffff, { map: tex.factoryWall, roughness: 0.65, metalness: 0.25 })
        : matStd(isC ? 0x1e293b : 0xb4c2d1, { roughness: isB ? 0.8 : 0.38 });
      const roofMat = matStd(isC ? 0x334155 : isB ? 0x475569 : 0x64748b, { roughness: 0.65 });
      const skyMat = matStd(0xfef08a, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.25,
        roughness: 0.2,
      });
      animRefs.winMats.push({ mat: skyMat, dayColor: 0xbae6fd, nightEmissive: 0xf59e0b, nightInt: 1.15 });

      // 经典锯齿形天窗厂房 (Sawtooth Workshop: Lv.1 两跨, Lv.2 三跨！)
      const bays = isLv2 ? 3 : 2;
      const bayW = isLv2 ? 0.42 : 0.52;
      const startX = -0.66 + bayW / 2;
      for (let b = 0; b < bays; b++) {
        const bx = startX + b * bayW;
        // 厂房主箱体
        addPart(grp, new THREE.BoxGeometry(bayW - 0.02, 0.46, 0.96), wallMat, bx, 0.39, 0.18);
        // 锯齿斜屋顶（三棱柱效果：倾斜薄板 + 垂直采光天窗）
        addPart(grp, new THREE.BoxGeometry(bayW * 1.06, 0.04, 0.98), roofMat, bx - 0.02, 0.70, 0.18, 0, 0, 0.44);
        addPart(grp, new THREE.BoxGeometry(0.03, 0.20, 0.94), skyMat, bx + bayW * 0.44, 0.70, 0.18, 0, 0, 0, false);
      }

      // 工业圆柱储料罐 (Storage Silos)
      const siloMat = matStd(isC ? 0x475569 : isB ? 0xe2e8f0 : 0xcbd5e1, { metalness: isB ? 0.15 : 0.62, roughness: 0.36 });
      const siloPositions = isLv2 ? [[0.64, -0.42], [0.64, 0.02], [0.64, 0.44]] : [[0.58, -0.32], [0.58, 0.16]];
      siloPositions.forEach(([sx, sz]) => {
        addPart(grp, new THREE.CylinderGeometry(0.16, 0.16, 0.66, 14), siloMat, sx, 0.49, sz);
        addPart(grp, new THREE.ConeGeometry(0.165, 0.14, 14), matStd(isC ? 0xf59e0b : 0x475569), sx, 0.89, sz, 0, 0, 0, false);
      });

      // 厂区细长烟囱 + 橙色装卸龙门吊 (Lv.2)
      addPart(grp, new THREE.CylinderGeometry(0.06, 0.09, 1.05, 10), matStd(isC ? 0x334155 : 0x78716c), -0.62, 0.68, -0.54);
      addPart(grp, new THREE.CylinderGeometry(0.068, 0.072, 0.12, 10), matStd(0xf59e0b), -0.62, 1.08, -0.54, 0, 0, 0, false);
      if (isLv2) {
        const craneMat = matStd(0xf59e0b, { roughness: 0.45 });
        addPart(grp, new THREE.BoxGeometry(0.05, 0.48, 0.05), craneMat, -0.22, 0.40, -0.56);
        addPart(grp, new THREE.BoxGeometry(0.05, 0.48, 0.05), craneMat, 0.24, 0.40, -0.56);
        addPart(grp, new THREE.BoxGeometry(0.58, 0.06, 0.07), craneMat, 0.01, 0.64, -0.56);
      }

      // 停电指示灯
      const bMat = matStd(0xef4444, { emissive: 0xef4444, emissiveIntensity: 0.2 });
      const bMesh = addPart(grp, new THREE.SphereGeometry(0.05, 8, 8), bMat, -0.62, 1.24, -0.54, 0, 0, 0, false);
      animRefs.beacons.push({ mesh: bMesh, mat: bMat });
    }

    // ------------------------------------------------------------------
    // 8. 居民小区 (Residential District — 新增负荷): 错落多栋住宅楼 + 屋顶水箱 + 绿化庭院
    // ------------------------------------------------------------------
    else if (facId === "residential") {
      const bldMat1 = isA
        ? matStd(0xffffff, { map: tex.resFacade, roughness: 0.72 })
        : matStd(isC ? 0x1e293b : 0xfef3c7, { roughness: isB ? 0.85 : 0.4 });
      const bldMat2 = isA
        ? matStd(0xfde68a, { map: tex.resFacade, roughness: 0.72 })
        : matStd(isC ? 0x334155 : 0xfed7aa, { roughness: isB ? 0.85 : 0.4 });
      const roofMat = matStd(isC ? 0x0ea5e9 : isB ? 0xf97316 : 0xb45309, { roughness: 0.75 });
      const winMat = matStd(0xfef08a, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.32,
        roughness: 0.2,
      });
      animRefs.winMats.push({ mat: winMat, dayColor: 0x93c5fd, nightEmissive: 0xfbbf24, nightInt: 1.25 });

      const towers = isLv2
        ? [
            { x: -0.44, z: -0.34, w: 0.56, d: 0.48, h: 1.15, mat: bldMat1 },
            { x: 0.42, z: -0.28, w: 0.54, d: 0.50, h: 0.88, mat: bldMat2 },
            { x: -0.34, z: 0.40, w: 0.62, d: 0.44, h: 0.72, mat: bldMat2 },
            { x: 0.44, z: 0.42, w: 0.46, d: 0.44, h: 0.60, mat: bldMat1 },
          ]
        : [
            { x: -0.42, z: -0.32, w: 0.58, d: 0.48, h: 0.84, mat: bldMat1 },
            { x: 0.40, z: -0.24, w: 0.54, d: 0.50, h: 0.64, mat: bldMat2 },
            { x: -0.28, z: 0.38, w: 0.66, d: 0.42, h: 0.52, mat: bldMat2 },
          ];

      towers.forEach((tw, idx) => {
        addPart(grp, new THREE.BoxGeometry(tw.w, tw.h, tw.d), tw.mat, tw.x, 0.16 + tw.h / 2, tw.z);
        // 坡屋顶/女儿墙檐口
        addPart(grp, new THREE.BoxGeometry(tw.w + 0.05, 0.06, tw.d + 0.05), roofMat, tw.x, 0.16 + tw.h + 0.03, tw.z);
        // 屋顶太阳能热水器/水箱小细节
        addPart(grp, new THREE.BoxGeometry(0.14, 0.08, 0.12), matStd(isC ? 0x38bdf8 : 0x94a3b8), tw.x + 0.1, 0.16 + tw.h + 0.09, tw.z, 0, 0, 0, false);

        // 风格 B / C 清晰分层暖光窗带（风格 A 也加微光窗贴片确保夜晚/停电对比震撼！）
        const fl = Math.max(2, Math.floor(tw.h / 0.22));
        for (let f = 0; f < fl; f++) {
          const fy = 0.30 + f * 0.20;
          if (fy < 0.16 + tw.h - 0.08) {
            addPart(grp, new THREE.BoxGeometry(tw.w + 0.015, 0.08, tw.d + 0.015), winMat, tw.x, fy, tw.z, 0, 0, 0, false);
          }
        }
        // 首栋楼顶加停电应急灯
        if (idx === 0) {
          const bMat = matStd(0xef4444, { emissive: 0xef4444, emissiveIntensity: 0.15 });
          const bMesh = addPart(grp, new THREE.SphereGeometry(0.045, 8, 8), bMat, tw.x - 0.16, 0.16 + tw.h + 0.10, tw.z, 0, 0, 0, false);
          animRefs.beacons.push({ mesh: bMesh, mat: bMat });
        }
      });

      // 小区绿化庭院树
      if (!isLv2) {
        addMiniTree(grp, 0.44, 0.42, 1.0);
        addMiniTree(grp, 0.64, 0.28, 0.82);
        addMiniTree(grp, 0.24, 0.56, 0.78);
      } else {
        addMiniTree(grp, 0.04, 0.04, 0.85);
      }
    }

    // 隐形点击碰撞盒，方便点击任意模型直接聚焦该列 A/B/C 对比
    const hitMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1.9, 1.5, 1.9),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitMesh.position.y = 0.75;
    hitMesh.userData = { facId, styleId };
    grp.add(hitMesh);

    grp.userData = { facId, styleId, animRefs, hitMesh };
    return grp;
  }

  // ==================== 4. Three.js 展厅场景与交互主引擎 ====================
  const glCanvas = document.getElementById("gl-canvas");
  const hudCanvas = document.getElementById("hud-canvas");
  const hudCtx = hudCanvas.getContext("2d");

  const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, powerPreference: "high-performance" });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d1b2e);
  scene.fog = new THREE.FogExp2(0x0d1b2e, 0.015);

  const camera = new THREE.PerspectiveCamera(36, 1, 0.2, 150);

  // 光源
  const hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x334155, 0.78);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfffbeb, 1.15);
  sunLight.position.set(14, 22, 14);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 60;
  const sc = 16;
  sunLight.shadow.camera.left = -sc;
  sunLight.shadow.camera.right = sc;
  sunLight.shadow.camera.top = sc;
  sunLight.shadow.camera.bottom = -sc;
  sunLight.shadow.bias = -0.0005;
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0x38bdf8, 0.32);
  fillLight.position.set(-14, 10, -10);
  scene.add(fillLight);

  // 展厅地面（带极淡草地/技术网格分区，让 3 条风格跑道一目了然）
  const stageGroup = new THREE.Group();
  scene.add(stageGroup);

  const floorGeo = new THREE.PlaneGeometry(34, 18);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.92, metalness: 0.05 });
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.receiveShadow = true;
  stageGroup.add(floorMesh);

  // 3 条风格专属地台跑道
  const laneColors = { A: 0x334155, B: 0x3f6250, C: 0x0f172a };
  STYLES.forEach((st) => {
    const lane = new THREE.Mesh(
      new THREE.BoxGeometry(22.4, 0.04, 2.32),
      new THREE.MeshStandardMaterial({ color: laneColors[st.id], roughness: 0.88, metalness: st.id === "C" ? 0.35 : 0.05 })
    );
    lane.position.set(0, 0.01, st.z);
    lane.receiveShadow = true;
    stageGroup.add(lane);
  });

  const gridHelper = new THREE.GridHelper(32, 32, 0x334155, 0x1e293b);
  gridHelper.position.y = 0.005;
  stageGroup.add(gridHelper);

  // 状态变量
  const state = {
    env: "noon",      // "noon" | "night" | "blackout"
    camMode: "iso",   // "iso" | "closeup"
    level: 1,         // 1 | 2
    focusFac: "all",  // "all" | facId
    focusStyle: null, // null | "A" | "B" | "C"
    autoSpin: false,
  };

  // 轨道相机状态 + 平滑飞镜
  const camState = {
    target: new THREE.Vector3(0, 0.55, 0),
    yaw: 0.24,
    pitch: 0.62,
    dist: 17.5,
    anim: null,
  };

  function updateCamera() {
    const cp = Math.cos(camState.pitch);
    const sp = Math.sin(camState.pitch);
    camera.position.set(
      camState.target.x + camState.dist * cp * Math.sin(camState.yaw),
      camState.target.y + camState.dist * sp,
      camState.target.z + camState.dist * cp * Math.cos(camState.yaw)
    );
    camera.lookAt(camState.target);
  }

  function flyTo(tx, ty, tz, yaw, pitch, dist, dur = 0.55) {
    camState.anim = {
      startTs: null,
      dur,
      fromT: camState.target.clone(),
      toT: new THREE.Vector3(tx, ty, tz),
      fromYaw: camState.yaw,
      toYaw: yaw,
      fromPitch: camState.pitch,
      toPitch: pitch,
      fromDist: camState.dist,
      toDist: dist,
    };
  }

  function applyCameraPreset() {
    const isClose = state.camMode === "closeup";
    if (state.focusFac !== "all") {
      const idx = FACILITIES.findIndex((f) => f.id === state.focusFac);
      const x = colX(idx);
      // 侧向 3/4 视角：让该设施的 A / B / C 三套风格正好从左到右一字排开同屏对比！
      flyTo(x, 0.58, 0.0, Math.PI * 0.46, isClose ? 0.42 : 0.64, isClose ? 6.8 : 9.4);
    } else if (state.focusStyle) {
      const st = STYLES.find((s) => s.id === state.focusStyle);
      flyTo(0, 0.5, st.z, 0.10, isClose ? 0.46 : 0.64, isClose ? 11.5 : 15.2);
    } else {
      flyTo(0, 0.45, 0.35, 0.06, isClose ? 0.50 : 0.68, isClose ? 15.6 : 23.0);
    }
  }

  // 构建 3 × 8 = 24 个精细模型
  const tex = getTextures();
  const modelsGroup = new THREE.Group();
  scene.add(modelsGroup);
  let allModels = [];
  let hitMeshes = [];

  function rebuildAllModels() {
    while (modelsGroup.children.length > 0) {
      modelsGroup.remove(modelsGroup.children[0]);
    }
    allModels = [];
    hitMeshes = [];
    STYLES.forEach((st) => {
      FACILITIES.forEach((fac, idx) => {
        const m = buildFacilityModel(fac.id, st.id, state.level, tex);
        m.position.set(colX(idx), 0.03, st.z);
        modelsGroup.add(m);
        allModels.push(m);
        hitMeshes.push(m.userData.hitMesh);
      });
    });
    applyEnvironmentLighting();
  }

  function applyEnvironmentLighting() {
    const isNoon = state.env === "noon";
    const isNight = state.env === "night";
    const isBlackout = state.env === "blackout";

    if (isNoon) {
      scene.background.setHex(0x162b46);
      scene.fog.color.setHex(0x162b46);
      sunLight.color.setHex(0xfffbeb);
      sunLight.intensity = 1.18;
      sunLight.position.set(14, 22, 14);
      hemiLight.intensity = 0.82;
      fillLight.intensity = 0.32;
      renderer.toneMappingExposure = 0.98;
    } else if (isNight) {
      scene.background.setHex(0x050b18);
      scene.fog.color.setHex(0x050b18);
      sunLight.color.setHex(0x60a5fa);
      sunLight.intensity = 0.36;
      sunLight.position.set(-10, 16, 12);
      hemiLight.intensity = 0.36;
      fillLight.intensity = 0.42;
      renderer.toneMappingExposure = 1.02;
    } else {
      // 🚨 停电风暴态
      scene.background.setHex(0x18090f);
      scene.fog.color.setHex(0x18090f);
      sunLight.color.setHex(0xfca5a5);
      sunLight.intensity = 0.28;
      hemiLight.intensity = 0.26;
      fillLight.intensity = 0.25;
      renderer.toneMappingExposure = 0.94;
    }

    // 同步建筑窗格与功能灯条状态
    allModels.forEach((m) => {
      const ar = m.userData.animRefs;
      ar.winMats.forEach((w) => {
        if (isBlackout && ar.isLoad) {
          w.mat.color.setHex(0x0f172a);
          w.mat.emissive.setHex(0x000000);
          w.mat.emissiveIntensity = 0.0;
        } else if (isNight) {
          w.mat.color.setHex(w.nightEmissive);
          w.mat.emissive.setHex(w.nightEmissive);
          w.mat.emissiveIntensity = w.nightInt;
        } else {
          w.mat.color.setHex(w.dayColor);
          w.mat.emissive.setHex(0x000000);
          w.mat.emissiveIntensity = 0.08;
        }
      });
      ar.emissiveMats.forEach((e) => {
        e.mat.emissiveIntensity = isBlackout ? 0.12 : isNight ? e.night : e.day;
      });
    });
  }

  // ==================== 5. 2D HUD 悬浮标签（自动避让不遮挡模型） ====================
  function project(vec3) {
    const v = vec3.clone().project(camera);
    if (v.z > 1) return null;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
    };
  }

  function drawLabels() {
    hudCtx.clearRect(0, 0, w, h);

    // 1. 若聚焦单个设施，在 A / B / C 三个模型上方直接标出大号醒目风格徽章
    if (state.focusFac !== "all") {
      const idx = FACILITIES.findIndex((f) => f.id === state.focusFac);
      const fac = FACILITIES[idx];
      const x = colX(idx);
      STYLES.forEach((st) => {
        const sp = project(new THREE.Vector3(x, 1.72, st.z));
        if (!sp) return;
        hudCtx.save();
        hudCtx.font = "800 12.5px 'Microsoft YaHei', sans-serif";
        const txt = `${st.short} · ${fac.name}${state.level === 2 ? " Lv.2" : ""}`;
        const tw = hudCtx.measureText(txt).width + 18;
        hudCtx.fillStyle = "rgba(7, 14, 28, 0.88)";
        hudCtx.strokeStyle = st.color;
        hudCtx.lineWidth = 1.6;
        hudCtx.beginPath();
        hudCtx.roundRect(sp.x - tw / 2, sp.y - 14, tw, 26, 99);
        hudCtx.fill();
        hudCtx.stroke();
        hudCtx.fillStyle = st.color;
        hudCtx.textAlign = "center";
        hudCtx.textBaseline = "middle";
        hudCtx.fillText(txt, sp.x, sp.y - 1);
        hudCtx.restore();
      });
      return;
    }

    // 2. 全览矩阵模式：每列顶部标设施名称 + 每行左侧标风格 A / B / C
    FACILITIES.forEach((fac, idx) => {
      const sp = project(new THREE.Vector3(colX(idx), 0.25, -4.55));
      if (!sp) return;
      hudCtx.save();
      hudCtx.font = "800 11.5px 'Microsoft YaHei', sans-serif";
      const tw = hudCtx.measureText(fac.name).width + 14;
      hudCtx.fillStyle = "rgba(8, 15, 30, 0.84)";
      hudCtx.strokeStyle = fac.isLoad ? "rgba(251,191,36,0.55)" : "rgba(56,189,248,0.48)";
      hudCtx.lineWidth = 1;
      hudCtx.beginPath();
      hudCtx.roundRect(sp.x - tw / 2, sp.y - 11, tw, 22, 6);
      hudCtx.fill();
      hudCtx.stroke();
      hudCtx.fillStyle = fac.isLoad ? "#fef08a" : "#e0f2fe";
      hudCtx.textAlign = "center";
      hudCtx.textBaseline = "middle";
      hudCtx.fillText(fac.name, sp.x, sp.y);
      hudCtx.restore();
    });

    STYLES.forEach((st) => {
      const sp = project(new THREE.Vector3(-11.4, 0.45, st.z));
      if (!sp) return;
      hudCtx.save();
      hudCtx.font = "900 12px 'Microsoft YaHei', sans-serif";
      const tw = hudCtx.measureText(st.short).width + 16;
      hudCtx.fillStyle = "rgba(7, 14, 28, 0.9)";
      hudCtx.strokeStyle = st.color;
      hudCtx.lineWidth = 1.6;
      hudCtx.beginPath();
      hudCtx.roundRect(sp.x - tw / 2, sp.y - 12, tw, 24, 99);
      hudCtx.fill();
      hudCtx.stroke();
      hudCtx.fillStyle = st.color;
      hudCtx.textAlign = "center";
      hudCtx.textBaseline = "middle";
      hudCtx.fillText(st.short, sp.x, sp.y);
      hudCtx.restore();
    });
  }

  // ==================== 6. 鼠标轨道控制 + 点击聚焦 ====================
  let w = window.innerWidth, h = window.innerHeight;
  function resize() {
    w = window.innerWidth;
    h = window.innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    hudCanvas.width = Math.floor(w * dpr);
    hudCanvas.height = Math.floor(h * dpr);
    hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    updateCamera();
  }
  window.addEventListener("resize", resize);

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let dragMode = null, dragStart = { x: 0, y: 0 }, moved = false;
  let yawStart = 0, pitchStart = 0, targetStart = new THREE.Vector3();

  glCanvas.addEventListener("contextmenu", (e) => e.preventDefault());
  glCanvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    camState.anim = null;
    camState.dist = Math.max(4.0, Math.min(30.0, camState.dist * (e.deltaY < 0 ? 0.9 : 1.11)));
    updateCamera();
  }, { passive: false });

  glCanvas.addEventListener("mousedown", (e) => {
    camState.anim = null;
    moved = false;
    dragStart = { x: e.clientX, y: e.clientY };
    if (e.button === 2 || e.shiftKey) {
      dragMode = "pan";
      targetStart.copy(camState.target);
    } else if (e.button === 0) {
      dragMode = "orbit";
      yawStart = camState.yaw;
      pitchStart = camState.pitch;
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragMode) return;
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    if (Math.hypot(dx, dy) > 5) moved = true;
    if (!moved) return;

    if (dragMode === "orbit") {
      camState.yaw = yawStart - dx * 0.007;
      camState.pitch = Math.max(0.18, Math.min(1.38, pitchStart + dy * 0.006));
      updateCamera();
    } else if (dragMode === "pan") {
      const scale = camState.dist * 0.0014;
      const right = new THREE.Vector3(Math.cos(camState.yaw), 0, -Math.sin(camState.yaw));
      const fwd = new THREE.Vector3(-Math.sin(camState.yaw), 0, -Math.cos(camState.yaw));
      camState.target.copy(targetStart).addScaledVector(right, -dx * scale).addScaledVector(fwd, dy * scale);
      updateCamera();
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (!moved && dragMode === "orbit") {
      ndc.x = (e.clientX / w) * 2 - 1;
      ndc.y = -(e.clientY / h) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(hitMeshes, false);
      if (hits.length > 0) {
        const { facId } = hits[0].object.userData;
        selectFacility(facId, true);
      }
    }
    dragMode = null;
  });

  // ==================== 7. UI 按钮绑定 ====================
  function selectFacility(facId, forceCloseup = false) {
    state.focusFac = facId;
    state.focusStyle = null;
    if (forceCloseup && facId !== "all") state.camMode = "closeup";
    document.querySelectorAll("#fac-bar .chip-btn").forEach((b) => b.classList.toggle("active", b.dataset.fac === facId));
    document.querySelectorAll(".st-card").forEach((c) => c.classList.remove("active"));
    document.querySelectorAll("[data-cam]").forEach((b) => b.classList.toggle("active", b.dataset.cam === state.camMode));
    applyCameraPreset();
  }

  document.querySelectorAll("[data-env]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.env = btn.dataset.env;
      document.querySelectorAll("[data-env]").forEach((b) => b.classList.toggle("active", b === btn));
      applyEnvironmentLighting();
    });
  });

  document.querySelectorAll("[data-cam]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.camMode = btn.dataset.cam;
      document.querySelectorAll("[data-cam]").forEach((b) => b.classList.toggle("active", b === btn));
      applyCameraPreset();
    });
  });

  document.querySelectorAll("[data-lv]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.level = parseInt(btn.dataset.lv, 10);
      document.querySelectorAll("[data-lv]").forEach((b) => b.classList.toggle("active", b === btn));
      rebuildAllModels();
    });
  });

  document.querySelectorAll("#fac-bar .chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => selectFacility(btn.dataset.fac, btn.dataset.fac !== "all"));
  });

  document.querySelectorAll(".st-card").forEach((card) => {
    card.addEventListener("click", () => {
      const sid = card.dataset.style;
      state.focusStyle = state.focusStyle === sid ? null : sid;
      state.focusFac = "all";
      document.querySelectorAll("#fac-bar .chip-btn").forEach((b) => b.classList.toggle("active", b.dataset.fac === "all"));
      document.querySelectorAll(".st-card").forEach((c) => c.classList.toggle("active", c.dataset.style === state.focusStyle));
      applyCameraPreset();
    });
  });

  document.getElementById("btn-spin").addEventListener("click", (e) => {
    state.autoSpin = !state.autoSpin;
    e.currentTarget.classList.toggle("active", state.autoSpin);
  });

  // 若是直接双击离线 HTML 打开，隐藏“返回主沙盒”相对路径按钮
  if (location.protocol === "file:") {
    document.querySelectorAll(".back-home-link").forEach((el) => (el.style.display = "none"));
  }

  // ==================== 8. 动画循环 ====================
  let lastTs = 0;
  function loop(ts) {
    const dt = Math.min(0.06, Math.max(0.001, (ts - lastTs) * 0.001));
    lastTs = ts;
    const tSec = ts * 0.001;

    if (camState.anim) {
      if (camState.anim.startTs === null) camState.anim.startTs = ts;
      const raw = Math.max(0, Math.min(1, ((ts - camState.anim.startTs) * 0.001) / camState.anim.dur));
      const ease = 1 - Math.pow(1 - raw, 3);
      camState.target.lerpVectors(camState.anim.fromT, camState.anim.toT, ease);
      camState.yaw = camState.anim.fromYaw + (camState.anim.toYaw - camState.anim.fromYaw) * ease;
      camState.pitch = camState.anim.fromPitch + (camState.anim.toPitch - camState.anim.fromPitch) * ease;
      camState.dist = camState.anim.fromDist + (camState.anim.toDist - camState.anim.fromDist) * ease;
      updateCamera();
      if (raw >= 1) camState.anim = null;
    } else if (state.autoSpin) {
      camState.yaw += 0.28 * dt;
      updateCamera();
    }

    // 电抗器感性磁环浮动 + 停电应急灯闪烁
    const isBlackout = state.env === "blackout";
    allModels.forEach((m) => {
      const ar = m.userData.animRefs;
      ar.pulseRings.forEach((pr) => {
        const s = 0.94 + 0.12 * Math.sin(tSec * 3.4 + pr.phase);
        pr.mesh.scale.set(s, s, 1);
        pr.mesh.position.y = pr.baseY + Math.sin(tSec * 2.2 + pr.phase) * 0.08;
      });
      ar.beacons.forEach((bc) => {
        if (isBlackout) {
          bc.mat.emissiveIntensity = Math.sin(tSec * 8.5) > 0 ? 1.8 : 0.1;
        } else {
          bc.mat.emissiveIntensity = state.env === "night" ? (Math.sin(tSec * 2.8) > 0 ? 0.9 : 0.15) : 0.15;
        }
      });
    });

    renderer.render(scene, camera);
    drawLabels();
    requestAnimationFrame(loop);
  }

  // 暴露调试句柄便于测试脚本聚焦切换
  window.modelDemo = { selectFacility, state, rebuildAllModels, applyEnvironmentLighting, applyCameraPreset };

  rebuildAllModels();
  resize();
  applyCameraPreset();
  requestAnimationFrame(loop);
})();
