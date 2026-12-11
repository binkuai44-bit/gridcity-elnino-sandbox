/**
 * 零外部音频资源 Web Audio 程序化电网调度音效合成器
 * - 无需任何 .mp3/.wav 文件（0 KB 资源体积，100% 离线单文件兼容）
 * - 实时合成：高压断路器合闸咔哒声、雷击轰鸣 + 电弧滋滋声、过载双音告警、失电低频警报、技改/日结和弦音
 */
(function () {
  class GridSoundEngine {
    constructor() {
      this.enabled = true;
      this.ctx = null;
      this._lastWarnTs = 0;
      this._lastThunderTs = 0;
      this._noiseBuf = null;

      const unlock = () => {
        if (this.enabled) this._ensureCtx();
      };
      window.addEventListener("pointerdown", unlock, { passive: true });
      window.addEventListener("keydown", unlock, { passive: true });
    }

    _ensureCtx() {
      if (!this.enabled) return null;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!this.ctx) {
        try {
          this.ctx = new AC();
        } catch {
          return null;
        }
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      if (!this._noiseBuf && this.ctx) {
        const sr = this.ctx.sampleRate;
        const len = Math.floor(sr * 1.8);
        const buf = this.ctx.createBuffer(1, len, sr);
        const data = buf.getChannelData(0);
        let last = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          last = (last + 0.06 * white) / 1.06;
          data[i] = white * 0.55 + last * 1.4;
        }
        this._noiseBuf = buf;
      }
      return this.ctx;
    }

    setEnabled(flag) {
      this.enabled = !!flag;
      if (this.enabled) {
        this._ensureCtx();
        this.playBreaker(true);
      }
      return this.enabled;
    }

    toggle() {
      return this.setEnabled(!this.enabled);
    }

    // 高压断路器合闸/分闸清脆机械声
    playBreaker(closing = true) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(closing ? 210 : 165, t);
      osc.frequency.exponentialRampToValueAtTime(closing ? 520 : 90, t + 0.065);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.09);

      if (this._noiseBuf) {
        const src = ctx.createBufferSource();
        src.buffer = this._noiseBuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 1800;
        bp.Q.value = 2.5;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.10, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
        src.connect(bp);
        bp.connect(ng);
        ng.connect(ctx.destination);
        src.start(t);
        src.stop(t + 0.04);
      }
    }

    // 雷击轰鸣 + 线路跳闸高压电弧爆裂滋滋声
    playThunderAndArc() {
      const nowMs = performance.now();
      if (nowMs - this._lastThunderTs < 450) return;
      this._lastThunderTs = nowMs;

      const ctx = this._ensureCtx();
      if (!ctx || !this._noiseBuf) return;
      const t = ctx.currentTime;

      // 1. 高压电弧撕裂声 (高频带通噪声 + 锯齿波调制)
      const arcNoise = ctx.createBufferSource();
      arcNoise.buffer = this._noiseBuf;
      const hp = ctx.createBiquadFilter();
      hp.type = "bandpass";
      hp.frequency.setValueAtTime(2400, t);
      hp.frequency.exponentialRampToValueAtTime(950, t + 0.28);
      hp.Q.value = 1.8;
      const ag = ctx.createGain();
      ag.gain.setValueAtTime(0.24, t);
      ag.gain.exponentialRampToValueAtTime(0.002, t + 0.30);
      arcNoise.connect(hp);
      hp.connect(ag);
      ag.connect(ctx.destination);
      arcNoise.start(t);
      arcNoise.stop(t + 0.32);

      const buzz = ctx.createOscillator();
      const bg = ctx.createGain();
      buzz.type = "sawtooth";
      buzz.frequency.setValueAtTime(100, t);
      buzz.frequency.linearRampToValueAtTime(55, t + 0.24);
      bg.gain.setValueAtTime(0.12, t);
      bg.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      buzz.connect(bg);
      bg.connect(ctx.destination);
      buzz.start(t);
      buzz.stop(t + 0.26);

      // 2. 低沉雷滚轰鸣 (低通滤波噪声长尾)
      const thSrc = ctx.createBufferSource();
      thSrc.buffer = this._noiseBuf;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(260, t + 0.03);
      lp.frequency.exponentialRampToValueAtTime(68, t + 1.35);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.01, t);
      tg.gain.linearRampToValueAtTime(0.32, t + 0.07);
      tg.gain.exponentialRampToValueAtTime(0.002, t + 1.45);
      thSrc.connect(lp);
      lp.connect(tg);
      tg.connect(ctx.destination);
      thSrc.start(t);
      thSrc.stop(t + 1.5);
    }

    // 线路严重过载/电压越限调度台轻提示双音（带冷却节流，绝不吵闹）
    playOverloadWarn() {
      const nowMs = performance.now();
      if (nowMs - this._lastWarnTs < 3200) return;
      this._lastWarnTs = nowMs;

      const ctx = this._ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      [740, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const st = t + i * 0.09;
        g.gain.setValueAtTime(0.07, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.08);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.085);
      });
    }

    // 城区突发失电/UVLS 动作低频警示音
    playBlackoutAlarm() {
      const nowMs = performance.now();
      if (nowMs - this._lastWarnTs < 2000) return;
      this._lastWarnTs = nowMs;

      const ctx = this._ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(320, t);
      osc.frequency.linearRampToValueAtTime(175, t + 0.34);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.4);
    }

    // 技改升级 / 日结通关明亮和弦提示音
    playChime(grand = false) {
      const ctx = this._ensureCtx();
      if (!ctx) return;
      const t = ctx.currentTime;
      const notes = grand ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880.0];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const st = t + idx * 0.075;
        g.gain.setValueAtTime(0.10, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.36);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.38);
      });
    }
  }

  window.GridSoundEngine = GridSoundEngine;
})();
