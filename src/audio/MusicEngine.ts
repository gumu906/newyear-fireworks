import { BeatDetector, extractBands, SILENT_BEAT, type BeatResult } from './BeatDetector';
import { clamp, damp } from '../core/math';

export const AUDIO_EXTENSIONS = /\.(mp3|wav|ogg|m4a|aac|flac)$/i;
export const BELL_EXTENSIONS = /\.(mp3|wav|ogg|m4a|aac|flac)$/i;

export function isSupportedAudio(file: { name: string; type: string }): boolean {
  return AUDIO_EXTENSIONS.test(file.name) || /^audio\//i.test(file.type);
}

function makeImpulseResponse(ctx: AudioContext, seconds = 3.4, decay = 2.8): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(rate * seconds));
  const buffer = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, decay) * (i < rate * 0.015 ? i / (rate * 0.015) : 1);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return buffer;
}

/**
 * Local music engine: <audio> + Web Audio analyser + adaptive beat tracking,
 * a no-music simulated-beat mode, ceremony volume envelope, and a synthesized
 * bell (with optional user-supplied bell buffer). Nothing leaves the browser.
 */
export class MusicEngine {
  private ctx: AudioContext | null = null;
  private readonly audio: HTMLAudioElement;
  private mediaSource: MediaElementAudioSourceNode | null = null;
  private trackGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array = new Uint8Array(1024);
  private readonly detector = new BeatDetector();
  private objectUrl: string | null = null;

  hasTrack = false;
  trackName = '';
  duration = 0;
  private playingFlag = false;
  private demoPlaying = false;
  private demoTime = 0;
  private demoBeatIndex = 0;
  private demoNextBeat = 0;
  private demoIntensity = 0.5;
  private lastDemoStrong = false;
  private lastDemoWeak = false;
  private lastRealResult: BeatResult = { ...SILENT_BEAT };

  volume = 0.8;
  private fadeCurrent = 1;
  private fadeTarget = 1;
  private fadeRate = 2.2;

  customBellBuffer: AudioBuffer | null = null;
  customBellName = '';

  onTrackChange: (() => void) | null = null;
  onPlaybackChange: (() => void) | null = null;

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.style.display = 'none';
    if (typeof document !== 'undefined' && document.body) document.body.appendChild(this.audio);
    this.audio.addEventListener('ended', () => {
      this.playingFlag = false;
      this.onPlaybackChange?.();
    });
  }

  get isPlaying(): boolean {
    return this.hasTrack ? this.playingFlag : this.demoPlaying;
  }

  get currentTime(): number {
    return this.hasTrack ? this.audio.currentTime || 0 : this.demoTime;
  }

  get isDemo(): boolean {
    return !this.hasTrack;
  }

  get beatDriving(): boolean {
    return this.isPlaying;
  }

  get fade(): number {
    return this.fadeCurrent;
  }

  /** Must be called from a user gesture before any sound can be produced. */
  async unlock(): Promise<boolean> {
    if (!this.ctx) {
      const AC: typeof AudioContext | undefined =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return false;
      const ctx = new AC();
      this.ctx = ctx;
      this.trackGain = ctx.createGain();
      this.trackGain.gain.value = this.fadeCurrent;
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.5;
      this.analyser.minDecibels = -95;
      this.analyser.maxDecibels = -12;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.trackGain.connect(this.analyser);
      this.analyser.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.ensureMediaSource();
    }
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        /* resume can be rejected without a gesture; caller retries on next click */
      }
    }
    return this.ctx.state === 'running';
  }

  private ensureMediaSource(): void {
    if (!this.ctx || this.mediaSource || !this.trackGain) return;
    try {
      this.mediaSource = this.ctx.createMediaElementSource(this.audio);
      this.mediaSource.connect(this.trackGain);
    } catch {
      this.mediaSource = null;
    }
  }

  async loadTrack(file: File): Promise<void> {
    if (!isSupportedAudio(file)) throw new Error('UNSUPPORTED_AUDIO');
    await this.unlock();
    this.pause();
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.hasTrack = false;
    this.playingFlag = false;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    const url = URL.createObjectURL(file);
    this.objectUrl = url;
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error('AUDIO_TIMEOUT'));
      }, 15000);
      const onMeta = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error('AUDIO_DECODE_FAILED'));
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        this.audio.removeEventListener('loadedmetadata', onMeta);
        this.audio.removeEventListener('error', onErr);
      };
      this.audio.addEventListener('loadedmetadata', onMeta, { once: true });
      this.audio.addEventListener('error', onErr, { once: true });
    });
    this.audio.src = url;
    this.audio.load();
    try {
      await loaded;
    } catch (err) {
      URL.revokeObjectURL(url);
      this.objectUrl = null;
      this.audio.removeAttribute('src');
      throw err;
    }
    if (!Number.isFinite(this.audio.duration) || this.audio.duration <= 0) {
      URL.revokeObjectURL(url);
      this.objectUrl = null;
      throw new Error('AUDIO_BAD_DURATION');
    }
    this.ensureMediaSource();
    this.hasTrack = true;
    this.demoPlaying = false;
    this.trackName = file.name;
    this.duration = this.audio.duration;
    this.audio.currentTime = 0;
    this.detector.reset();
    this.lastRealResult = { ...SILENT_BEAT };
    this.onTrackChange?.();
  }

  async play(): Promise<void> {
    if (this.hasTrack) {
      await this.unlock();
      try {
        await this.audio.play();
        this.playingFlag = true;
      } catch (err) {
        this.playingFlag = false;
        throw err;
      }
    } else {
      this.demoPlaying = true;
    }
    this.onPlaybackChange?.();
  }

  pause(): void {
    if (this.hasTrack) {
      this.audio.pause();
      this.playingFlag = false;
    } else {
      this.demoPlaying = false;
    }
    this.onPlaybackChange?.();
  }

  async toggle(): Promise<void> {
    if (this.isPlaying) this.pause();
    else await this.play();
  }

  async restartFromZero(): Promise<void> {
    if (this.hasTrack) {
      try {
        this.audio.pause();
      } catch {}
      this.audio.currentTime = 0;
      this.detector.reset();
      this.lastRealResult = { ...SILENT_BEAT };
      await this.play();
    } else {
      this.demoTime = 0;
      this.demoNextBeat = 0;
      this.demoBeatIndex = 0;
      this.demoIntensity = 0.35;
      this.demoPlaying = true;
      this.onPlaybackChange?.();
    }
  }

  seek(t: number): void {
    if (!this.hasTrack) return;
    const d = clamp(t, 0, Math.max(0, this.duration));
    try {
      this.audio.currentTime = d;
    } catch {}
    this.detector.reset();
    this.lastRealResult = { ...SILENT_BEAT };
  }

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.025);
    }
  }

  setFadeTarget(target: number, rate = 2.2): void {
    this.fadeTarget = clamp(target, 0, 1);
    this.fadeRate = Math.max(0.05, rate);
  }

  setFadeImmediate(v: number): void {
    this.fadeCurrent = clamp(v, 0, 1);
    this.fadeTarget = this.fadeCurrent;
    if (this.trackGain && this.ctx) this.trackGain.gain.setValueAtTime(this.fadeCurrent, this.ctx.currentTime);
  }

  /**
   * Advance the engine. Call once per rendered frame with the same dt as the
   * show clock. Beat analysis only runs while the page is visible.
   */
  tick(dt: number, sensitivity = 1): BeatResult {
    this.fadeCurrent = damp(this.fadeCurrent, this.fadeTarget, this.fadeRate, dt);
    if (this.trackGain && this.ctx) {
      this.trackGain.gain.setTargetAtTime(this.fadeCurrent, this.ctx.currentTime, 0.03);
    }

    if (!this.hasTrack) {
      return this.tickDemo(dt);
    }
    if (!this.playingFlag || !this.ctx || !this.analyser || this.ctx.state !== 'running') {
      this.lastRealResult = { ...SILENT_BEAT };
      return this.lastRealResult;
    }
    if (this.audio.readyState < 2) return { ...SILENT_BEAT };
    this.analyser.getByteFrequencyData(this.freqData);
    const bands = extractBands(this.freqData, this.ctx.sampleRate, this.analyser.fftSize);
    const res = this.detector.process(bands, dt, sensitivity);
    this.lastRealResult = res;
    return res;
  }

  private tickDemo(dt: number): BeatResult {
    const interval = 60 / 104; // 104 BPM
    if (!this.demoPlaying) {
      this.lastDemoStrong = false;
      this.lastDemoWeak = false;
      return { strong: false, weak: false, intensity: this.demoIntensity * 0.3, energy: this.demoIntensity * 0.3, bass: 0 };
    }
    this.demoTime += dt;
    this.demoNextBeat -= dt;
    let strong = false;
    let weak = false;
    if (this.demoNextBeat <= 0) {
      if (this.demoTime === dt) {
        this.demoNextBeat = interval;
      } else {
        this.demoNextBeat += interval;
        if (this.demoNextBeat <= 0) this.demoNextBeat = interval;
      }
      strong = this.demoBeatIndex % 2 === 0;
      weak = !strong;
      this.demoBeatIndex++;
    }
    // A 32-beat energy arc: quiet → build → climax → release, looped.
    const phase = (this.demoBeatIndex + (1 - clamp(this.demoNextBeat / interval, 0, 1))) % 32;
    let target: number;
    if (phase < 5) target = 0.24;
    else if (phase < 13) target = 0.24 + ((phase - 5) / 8) * 0.68;
    else if (phase < 23) target = 0.92 + 0.06 * Math.sin((phase - 13) * 1.2);
    else target = 0.92 - ((phase - 23) / 9) * 0.68;
    this.demoIntensity = damp(this.demoIntensity, target, 2.4, dt);
    this.lastDemoStrong = strong;
    this.lastDemoWeak = weak;
    return { strong, weak, intensity: this.demoIntensity, energy: this.demoIntensity, bass: this.demoIntensity };
  }

  /** Synthesized distant bronze bell with inharmonic partials and a soft tail. */
  async playBell(): Promise<void> {
    const ok = await this.unlock();
    if (!ok || !this.ctx) return;
    const ctx = this.ctx;
    if (this.customBellBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.customBellBuffer;
      const g = ctx.createGain();
      g.gain.value = Math.max(0.05, this.volume);
      src.connect(g);
      g.connect(ctx.destination);
      src.start();
      return;
    }
    const now = ctx.currentTime + 0.02;
    const bus = ctx.createGain();
    bus.gain.value = 0.44 * Math.max(0.05, this.volume);
    const dry = ctx.createGain();
    dry.gain.value = 0.8;
    bus.connect(dry);
    dry.connect(ctx.destination);

    // Lush algorithmic tail.
    const convolver = ctx.createConvolver();
    convolver.buffer = makeImpulseResponse(ctx, 3.6, 2.6);
    const wet = ctx.createGain();
    wet.gain.value = 0.38;
    bus.connect(convolver);
    convolver.connect(wet);
    wet.connect(ctx.destination);

    const base = 146.83; // D3
    const partials: Array<[ratio: number, amp: number, decay: number]> = [
      [0.5, 0.16, 7.0],
      [1.0, 0.4, 5.6],
      [1.19, 0.22, 4.3],
      [1.5, 0.16, 3.7],
      [2.0, 0.28, 3.3],
      [2.51, 0.1, 2.7],
      [3.0, 0.12, 2.3],
      [4.2, 0.07, 1.7],
      [5.43, 0.05, 1.3],
      [6.8, 0.03, 1.0],
    ];
    for (const [ratio, amp, decay] of partials) {
      for (const detune of [-0.0016, 0.0021]) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        const f = base * ratio * (1 + detune);
        osc.frequency.setValueAtTime(f * 1.004, now);
        osc.frequency.exponentialRampToValueAtTime(f, now + 0.09);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(amp * 0.5, now + 0.01);
        g.gain.setTargetAtTime(0, now + 0.01, decay / 4.2);
        osc.connect(g);
        g.connect(bus);
        osc.start(now);
        osc.stop(now + decay + 0.1);
      }
    }
    // Soft mallet transient.
    const noiseLen = Math.floor(ctx.sampleRate * 0.08);
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) nd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / noiseLen, 3);
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1500;
    bp.Q.value = 0.7;
    const ng = ctx.createGain();
    ng.gain.value = 0.18;
    noise.connect(bp);
    bp.connect(ng);
    ng.connect(bus);
    noise.start(now);
  }

  async loadBellFile(file: File): Promise<void> {
    if (!BELL_EXTENSIONS.test(file.name) && !/^audio\//i.test(file.type)) throw new Error('UNSUPPORTED_BELL');
    const ok = await this.unlock();
    if (!ok || !this.ctx) throw new Error('AUDIO_CONTEXT_UNAVAILABLE');
    const data = await file.arrayBuffer();
    const decoded = await new Promise<AudioBuffer>((resolve, reject) => {
      const p = this.ctx!.decodeAudioData(data, resolve, (e) => reject(e));
      if (p && typeof (p as Promise<AudioBuffer>).then === 'function') (p as Promise<AudioBuffer>).then(resolve, reject);
    });
    this.customBellBuffer = decoded;
    this.customBellName = file.name;
  }

  clearBellFile(): void {
    this.customBellBuffer = null;
    this.customBellName = '';
  }
}
