/* Snowfall, fireworks and confetti rendered on two fixed canvases. */
(function (global) {
  'use strict';

  const reduceMotion = global.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PALETTE = ['#ff3b4f', '#ffd36b', '#ffffff', '#ff8fa0', '#f5c542', '#7ee0a1', '#9fd3ff'];
  const CONFETTI = ['#c8102e', '#e8304a', '#ffffff', '#d4a843', '#f5d27a', '#2e8b57'];
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[(Math.random() * arr.length) | 0];

  function fit(canvas) {
    const dpr = Math.min(global.devicePixelRatio || 1, 2);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    canvas.style.width = innerWidth + 'px';
    canvas.style.height = innerHeight + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  /* ---------------- Snow ---------------- */
  const snow = {
    flakes: [],
    start(canvas) {
      this.canvas = canvas;
      this.ctx = fit(canvas);
      const count = reduceMotion ? 40 : Math.min(160, Math.round(innerWidth / 9));
      this.flakes = Array.from({ length: count }, () => this.make(true));
      addEventListener('resize', () => {
        this.ctx = fit(canvas);
      });
      const loop = () => {
        this.tick();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    },
    make(anywhere) {
      const r = rand(1, 3.6);
      return {
        x: rand(0, innerWidth),
        y: anywhere ? rand(0, innerHeight) : rand(-30, -5),
        r,
        vy: r * rand(0.18, 0.32) + 0.15,
        sway: rand(0.2, 0.8),
        phase: rand(0, Math.PI * 2),
        o: rand(0.45, 0.95),
      };
    },
    tick() {
      const { ctx } = this;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      ctx.fillStyle = '#fff';
      for (let i = 0; i < this.flakes.length; i++) {
        const f = this.flakes[i];
        f.phase += 0.012;
        f.y += f.vy;
        f.x += Math.sin(f.phase) * f.sway * 0.5;
        if (f.y > innerHeight + 10 || f.x < -20 || f.x > innerWidth + 20) this.flakes[i] = this.make(false);
        ctx.globalAlpha = f.o;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    },
  };

  /* ---------------- Fireworks + confetti ---------------- */
  const fx = {
    rockets: [],
    sparks: [],
    confetti: [],
    running: false,
    showTimer: null,
    showEnd: 0,

    init(canvas) {
      this.canvas = canvas;
      this.ctx = fit(canvas);
      addEventListener('resize', () => (this.ctx = fit(canvas)));
    },

    loop() {
      if (this.running) return;
      this.running = true;
      const step = () => {
        this.tick();
        if (this.rockets.length || this.sparks.length || this.confetti.length || this.showTimer) {
          requestAnimationFrame(step);
        } else {
          this.ctx.clearRect(0, 0, innerWidth, innerHeight);
          this.running = false;
        }
      };
      requestAnimationFrame(step);
    },

    launch(n = 1) {
      for (let i = 0; i < n; i++) {
        const x = rand(innerWidth * 0.12, innerWidth * 0.88);
        this.rockets.push({
          x,
          y: innerHeight + 10,
          vx: rand(-0.8, 0.8),
          vy: rand(-11, -8) * Math.min(1.15, innerHeight / 800 + 0.35),
          color: pick(PALETTE),
          trail: [],
        });
      }
      this.loop();
    },

    burst(x, y, color) {
      const count = reduceMotion ? 30 : (rand(55, 90) | 0);
      const base = color || pick(PALETTE);
      const ring = Math.random() < 0.3;
      for (let i = 0; i < count; i++) {
        const a = (Math.PI * 2 * i) / count + rand(-0.05, 0.05);
        const s = ring ? 4.2 : rand(1, 5.5);
        this.sparks.push({
          x,
          y,
          vx: Math.cos(a) * s,
          vy: Math.sin(a) * s,
          life: 0,
          max: rand(55, 95),
          color: Math.random() < 0.2 ? '#ffffff' : base,
          r: rand(1.2, 2.4),
        });
      }
      this.loop();
    },

    burstConfetti(n = 160, originX, originY) {
      const ox = originX ?? innerWidth / 2;
      const oy = originY ?? innerHeight * 0.65;
      for (let i = 0; i < (reduceMotion ? 50 : n); i++) {
        const a = rand(-Math.PI * 0.92, -Math.PI * 0.08);
        const s = rand(6, 15);
        this.confetti.push({
          x: ox + rand(-30, 30),
          y: oy,
          vx: Math.cos(a) * s,
          vy: Math.sin(a) * s,
          w: rand(6, 11),
          h: rand(3, 7),
          rot: rand(0, Math.PI),
          vr: rand(-0.25, 0.25),
          color: pick(CONFETTI),
          life: 0,
          max: rand(140, 220),
          round: Math.random() < 0.25,
        });
      }
      this.loop();
    },

    startShow({ duration = Infinity, rate = 650 } = {}) {
      this.stopShow();
      this.showEnd = duration === Infinity ? Infinity : performance.now() + duration;
      this.launch(2);
      this.showTimer = setInterval(() => {
        if (performance.now() > this.showEnd) return this.stopShow();
        this.launch(Math.random() < 0.35 ? 2 : 1);
      }, reduceMotion ? rate * 2.5 : rate);
      this.loop();
    },

    stopShow() {
      clearInterval(this.showTimer);
      this.showTimer = null;
    },

    tick() {
      const { ctx } = this;
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      ctx.globalCompositeOperation = 'lighter';

      for (let i = this.rockets.length - 1; i >= 0; i--) {
        const r = this.rockets[i];
        r.trail.push([r.x, r.y]);
        if (r.trail.length > 8) r.trail.shift();
        r.x += r.vx;
        r.y += r.vy;
        r.vy += 0.15;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        ctx.moveTo(r.trail[0][0], r.trail[0][1]);
        for (const [tx, ty] of r.trail) ctx.lineTo(tx, ty);
        ctx.stroke();
        if (r.vy >= -0.6) {
          this.burst(r.x, r.y, r.color);
          this.rockets.splice(i, 1);
        }
      }

      for (let i = this.sparks.length - 1; i >= 0; i--) {
        const p = this.sparks[i];
        p.life++;
        p.vx *= 0.975;
        p.vy = p.vy * 0.975 + 0.045;
        p.x += p.vx;
        p.y += p.vy;
        const t = 1 - p.life / p.max;
        if (t <= 0) {
          this.sparks.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = t;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * (0.6 + t * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalCompositeOperation = 'source-over';
      for (let i = this.confetti.length - 1; i >= 0; i--) {
        const c = this.confetti[i];
        c.life++;
        c.vx *= 0.985;
        c.vy = c.vy * 0.985 + 0.22;
        c.x += c.vx + Math.sin(c.life / 10) * 0.6;
        c.y += c.vy;
        c.rot += c.vr;
        const t = 1 - c.life / c.max;
        if (t <= 0 || c.y > innerHeight + 30) {
          this.confetti.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = Math.min(1, t * 2);
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rot);
        ctx.fillStyle = c.color;
        if (c.round) {
          ctx.beginPath();
          ctx.arc(0, 0, c.h / 1.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-c.w / 2, -c.h / 2, c.w, Math.abs(Math.cos(c.life / 8)) * c.h + 1);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    },
  };

  global.Effects = {
    init({ snowCanvas, fxCanvas }) {
      snow.start(snowCanvas);
      fx.init(fxCanvas);
    },
    startShow: (o) => fx.startShow(o),
    stopShow: () => fx.stopShow(),
    launch: (n) => fx.launch(n),
    burst: (x, y, c) => fx.burst(x, y, c),
    confetti: (n, x, y) => fx.burstConfetti(n, x, y),
    celebrate() {
      fx.burstConfetti(120, innerWidth * 0.3, innerHeight * 0.75);
      fx.burstConfetti(120, innerWidth * 0.7, innerHeight * 0.75);
      fx.launch(3);
      setTimeout(() => fx.launch(3), 500);
    },
  };
})(window);
