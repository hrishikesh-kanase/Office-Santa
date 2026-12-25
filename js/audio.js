/* Ambient holiday audio.
 * Plays assets/holiday-ambient.mp3 if present; otherwise falls back to a
 * synthesized Web Audio sleigh-bell rendition of "Jingle Bells". */
(function (global) {
  'use strict';

  const PREF = 'officeSanta.v1.audioMuted';
  const MP3 = 'assets/holiday-ambient.mp3';
  const N = {
    G4: 392, A4: 440, B4: 493.88, C5: 523.25, D5: 587.33, E5: 659.25,
    F5: 698.46, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5, G6: 1568,
  };
  const MELODY = [
    ['E5', 1], ['E5', 1], ['E5', 2], ['E5', 1], ['E5', 1], ['E5', 2],
    ['E5', 1], ['G5', 1], ['C5', 1.5], ['D5', 0.5], ['E5', 4],
    ['F5', 1], ['F5', 1], ['F5', 1.5], ['F5', 0.5], ['F5', 1], ['E5', 1], ['E5', 1], ['E5', 0.5], ['E5', 0.5],
    ['E5', 1], ['D5', 1], ['D5', 1], ['E5', 1], ['D5', 2], ['G5', 2],
  ];
  const BEAT = 0.3;

  let muted = localStorage.getItem(PREF) === '1';
  let mode = null; // 'mp3' | 'synth'
  let el = null;
  let ctx = null;
  let master = null;
  let loopTimer = null;
  const listeners = [];

  function getCtx() {
    if (!ctx) {
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function bell(freq, t, dur = 1.3, vol = 0.06) {
    [1, 2.76, 5.4].forEach((m, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq * m;
      const v = vol / (i * 1.8 + 1);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur / (i + 1));
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + dur + 0.05);
    });
  }

  function jingle(t) {
    // soft sleigh-bell shimmer
    const len = 0.08;
    const buf = ctx.createBuffer(1, ctx.sampleRate * len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    const g = ctx.createGain();
    g.gain.value = 0.025;
    src.connect(hp).connect(g).connect(master);
    src.start(t);
  }

  function playMelodyLoop() {
    loopTimer = null;
    if (muted || mode !== 'synth' || !getCtx()) return;
    let t = ctx.currentTime + 0.1;
    let beats = 0;
    for (const [n, b] of MELODY) {
      bell(N[n], t, 1.4, 0.05);
      t += b * BEAT;
      beats += b;
    }
    for (let i = 0; i < beats; i += 0.5) jingle(ctx.currentTime + 0.1 + i * BEAT);
    loopTimer = setTimeout(playMelodyLoop, (beats * BEAT + 2.5) * 1000);
  }

  function startSynth() {
    if (mode === 'synth') return;
    mode = 'synth';
    if (el) el.pause();
    if (!muted) playMelodyLoop();
  }

  function startAmbient() {
    if (muted) return;
    if (getCtx()) master.gain.setTargetAtTime(0.9, ctx.currentTime, 0.05);
    if (mode === 'synth') {
      if (!loopTimer) playMelodyLoop();
      return;
    }
    if (mode === 'mp3' && el) {
      el.play().catch(startSynth);
      return;
    }
    mode = 'mp3';
    el = new Audio(MP3);
    el.loop = true;
    el.volume = 0.35;
    el.addEventListener('error', startSynth, { once: true });
    el.play().catch(startSynth);
  }

  function stopAmbient() {
    if (el) el.pause();
    clearTimeout(loopTimer);
    loopTimer = null;
    if (ctx && master) master.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
  }

  const CHIMES = {
    success: [['C6', 0], ['E6', 0.09], ['G6', 0.18], ['C6', 0.3]],
    notify: [['G5', 0], ['C6', 0.14], ['E6', 0.28]],
    hohoho: [['C5', 0], ['C5', 0.35], ['G4', 0.7], ['E5', 1.1], ['G5', 1.25], ['C6', 1.4]],
    soft: [['E6', 0]],
  };

  global.HolidayAudio = {
    get muted() {
      return muted;
    },
    unlock() {
      getCtx();
      if (!muted) startAmbient();
    },
    toggle() {
      muted = !muted;
      localStorage.setItem(PREF, muted ? '1' : '0');
      muted ? stopAmbient() : startAmbient();
      listeners.forEach((fn) => fn(muted));
      return muted;
    },
    onChange(fn) {
      listeners.push(fn);
      fn(muted);
    },
    chime(type = 'success') {
      if (muted || !getCtx()) return;
      master.gain.setTargetAtTime(0.9, ctx.currentTime, 0.02);
      const t0 = ctx.currentTime + 0.02;
      (CHIMES[type] || CHIMES.success).forEach(([n, dt]) => bell(N[n], t0 + dt, 1.6, 0.09));
    },
  };
})(window);
