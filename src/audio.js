class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    try {
      const saved = localStorage.getItem('icecream_sound');
      if (saved === 'off') this.enabled = false;
    } catch {
      // Ignore storage errors in restricted environments
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    try {
      localStorage.setItem('icecream_sound', this.enabled ? 'on' : 'off');
    } catch {
      // Ignore
    }
  }

  toggle() {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  ensureContext() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playTone(freq, duration, type = 'sine', volume = 0.08, delay = 0, freqEnd = null) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (freqEnd !== null) {
      osc.frequency.exponentialRampToValueAtTime(freqEnd, now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  pickup() {
    this.playTone(360, 0.08, 'triangle', 0.07, 0, 520);
  }

  putdown() {
    this.playTone(420, 0.07, 'triangle', 0.055, 0, 260);
  }

  select() {
    this.playTone(620, 0.045, 'sine', 0.05, 0, 740);
  }

  swapPlayer(count = 1) {
    const base = 320 + Math.min(count, 4) * 35;
    this.playTone(base, 0.075, 'triangle', 0.08, 0, base * 1.4);
    this.playTone(base * 1.5, 0.07, 'sine', 0.05, 0.045, base * 1.8);
  }

  swapBot() {
    this.playTone(210, 0.06, 'sine', 0.032, 0, 175);
  }

  snatched() {
    this.playTone(280, 0.08, 'sawtooth', 0.035, 0, 180);
  }

  completeReady() {
    this.playTone(523.25, 0.14, 'triangle', 0.09, 0);
    this.playTone(659.25, 0.14, 'triangle', 0.09, 0.07);
    this.playTone(783.99, 0.22, 'triangle', 0.095, 0.14);
  }

  flipPlayer() {
    this.playTone(587.33, 0.11, 'sine', 0.085, 0);
    this.playTone(880, 0.2, 'triangle', 0.09, 0.065);
  }

  flipBot() {
    this.playTone(392, 0.12, 'triangle', 0.055, 0);
    this.playTone(311.13, 0.18, 'triangle', 0.05, 0.08);
  }

  tableSlam() {
    // Stronger physical table thud + crisp palm slap transient
    this.playTone(145, 0.25, 'sine', 0.22, 0, 35);
    this.playTone(98, 0.2, 'triangle', 0.17, 0.01, 32);
    this.playTone(300, 0.075, 'triangle', 0.11, 0, 72);
  }

  win() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => {
      this.playTone(n, i === notes.length - 1 ? 0.45 : 0.15, 'triangle', 0.1, i * 0.09);
    });
  }

  lose() {
    const notes = [392, 349.23, 311.13, 261.63];
    notes.forEach((n, i) => {
      this.playTone(n, i === notes.length - 1 ? 0.42 : 0.16, 'sine', 0.075, i * 0.11);
    });
  }
}

export const sound = new SoundEngine();
