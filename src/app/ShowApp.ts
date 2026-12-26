import { Color, PerspectiveCamera, Scene, Vector3 } from 'three';
import { BeatResult, SILENT_BEAT } from '../audio/BeatDetector';
import { isSupportedAudio, MusicEngine } from '../audio/MusicEngine';
import { clamp, damp, pickOne, randRange } from '../core/math';
import {
  loadSettings,
  normalizeSettings,
  saveSettings,
  Settings,
} from '../core/settings';
import {
  computeCountdownTarget,
  NewYearTimeline,
  TIMELINE,
  TimelineEvent,
  TimelineSnapshot,
} from '../core/timeline';
import type { FireworkKind } from '../fireworks/FireworksSystem';
import { PALETTE_INDEX } from '../fireworks/palettes';
import { FlightController } from '../flight/FlightController';
import { FlightInput } from '../flight/FlightInput';
import { loadFlightPrefs, saveFlightPrefs } from '../flight/flightConfig';
import type { FlightFrameCap, FlightPersisted, FlightQuality } from '../flight/flightConfig';
import { GestureRecognizer } from '../gestures/GestureRecognizer';
import type { GestureEvent, GestureSnapshot, HandInput } from '../gestures/GestureRecognizer';
import { HandTracker } from '../gestures/HandTracker';
import type { TrackerState } from '../gestures/HandTracker';
import { parseLrcFiles } from '../lyrics/LrcParser';
import { LyricsView } from '../lyrics/LyricsView';
import { PhotoManager } from '../media/PhotoManager';
import { PhotoStage } from '../media/PhotoStage';
import type { PhotoLayout } from '../media/PhotoStage';
import { normalizePhotoLook, photoLookPreset } from '../media/photoLook';
import type { PhotoLookPreset, PhotoLookState } from '../media/photoLook';
import { FireworkDirector } from '../pyro/FireworkDirector';
import { FINALE_CLIMAX_SHOTS } from '../pyro/FinaleClimax';
import { derivePyroBudget } from '../pyro/pyroConfig';
import { PerformanceGovernor } from '../render/PerformanceGovernor';
import { StageRenderer } from '../render/StageRenderer';
import { NightWorld } from '../scene/NightWorld';
import { TextParticles } from '../scene/TextParticles';
import type { TextVisualState } from '../scene/TextParticles';
import { initToasts, toast } from '../ui/feedback';
import { GestureView } from '../ui/GestureView';
import { hydrateIcons, icon } from '../ui/icons';
import { LayoutEditor } from '../ui/LayoutEditor';
import type { EditorBackgroundMode } from '../ui/LayoutEditor';
import { MusicPanel } from '../ui/MusicPanel';
import { PanelHost } from '../ui/PanelHost';
import { PhotoPanel } from '../ui/PhotoPanel';
import { SettingsPanel } from '../ui/SettingsPanel';

type PanelId = 'photos' | 'music' | 'gesture' | 'settings';

interface CountdownPlan {
  startAt: number;
  targetMs: number;
  year: number;
  durationSec: number;
}

const FIREWORK_KINDS: FireworkKind[] = ['sphere', 'willow', 'ring', 'heart', 'double', 'twinkle'];
const PALETTE_VALUES = Object.values(PALETTE_INDEX);
const CAMERA_FOCUS_Y = 13.5;
const CAMERA_FOCUS_Z = -6;
const CAMERA_DISTANCE = 40;
const CAMERA_FOV = 50;

function extractYear(label: string): number | null {
  const match = /(\d{4})/.exec(label);
  return match ? Number(match[1]) : null;
}

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0');
}

function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)} 月 ${pad2(d.getDate())} 日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * The conductor of the night: owns the renderer and every subsystem, wires DOM
 * controls to them, and turns timeline events into light, colour and sound.
 */
export class ShowApp {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly stage: StageRenderer;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private readonly world: NightWorld;
  private readonly fireworks: FireworkDirector;
  private readonly governor: PerformanceGovernor;
  private readonly flightPrefs: FlightPersisted;
  private readonly flight = new FlightController();
  private readonly flightInput: FlightInput;
  private readonly textParticles: TextParticles;

  private readonly settings: Settings = loadSettings();
  private readonly timeline = new NewYearTimeline(this.settings.middleDuration);
  private readonly music = new MusicEngine();
  private readonly photoManager = new PhotoManager();
  private readonly photoStage: PhotoStage;
  private readonly lyricsView: LyricsView;

  private readonly photoPanel: PhotoPanel;
  private readonly musicPanel: MusicPanel;
  private readonly settingsPanel: SettingsPanel;
  private readonly gestureView: GestureView;
  private readonly gestureLayer: HTMLElement;
  private readonly panelHost: PanelHost;
  private readonly editor: LayoutEditor;
  private readonly recognizer: GestureRecognizer;
  private tracker: HandTracker | null = null;

  private readonly heroEl: HTMLElement;
  private readonly heroYears: HTMLElement;
  private readonly heroDesc: HTMLElement;
  private readonly heroEyebrow: HTMLElement;
  private readonly heroOrbYear: HTMLElement;
  private readonly brandYear: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly startLabel: HTMLElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly phasePill: HTMLElement;
  private readonly phaseText: HTMLElement;
  private readonly dock: HTMLElement;
  private readonly photoCountEl: HTMLElement;
  private readonly photoEmptyHint: HTMLElement;
  private readonly countdownLayer: HTMLElement;
  private readonly countdownNum: HTMLElement;
  private readonly countdownSuffix: HTMLElement;
  private readonly countdownYear: HTMLElement;
  private readonly countdownRing: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerYear: HTMLElement;
  private readonly standbyLayer: HTMLElement;
  private readonly standbyYear: HTMLElement;
  private readonly standbyDays: HTMLElement;
  private readonly standbyHours: HTMLElement;
  private readonly standbyMins: HTMLElement;
  private readonly standbySecs: HTMLElement;
  private readonly standbyNote: HTMLElement;
  private readonly bootScreen: HTMLElement | null;
  private readonly flightHud: HTMLElement | null;
  private readonly flightBtn: HTMLButtonElement | null;
  private readonly flashColor = new Color(1, 0.82, 0.58);

  private readonly tmpFocus = new Vector3();

  // Clock and render state.
  private time = 0;
  private lastFrameMs = 0;
  private lastRenderedMs = 0;
  private rafId = 0;
  private bootDismissed = false;
  private disposed = false;
  private baseDpr = 1;
  private renderDpr = 1;
  private perfLevel = 0;
  private perfWindowMs = 0;
  private perfWindowFrames = 0;
  private perfSlowWindows = 0;
  private perfFastWindows = 0;
  private fpsEstimate = 60;
  private renderedFrames = 0;
  private frameCount = 0;
  private lastHudUpdate = 0;
  private lastPerfUiMs = 0;
  private flightActive = false;
  private flightLocked = false;

  // Camera state.
  private yaw = 0;
  private pitch = 0;
  private zoom = 1;
  private zoomTarget = 1;
  private dragYaw = 0;
  private dragPitch = 0;
  private pointerNX = 0;
  private pointerNY = 0;
  private pointerDown = false;
  private pointerId = -1;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartTime = 0;
  private dragStartYaw = 0;
  private dragStartPitch = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Show + ritual state.
  private countdownPlan: CountdownPlan | null = null;
  private activeTargetMs: number | null = null;
  private showStartedAtMs: number | null = null;
  private activeShowYear = extractYear(this.settings.targetYear) ?? new Date().getFullYear() + 1;
  private lastCountdownNum: number | null = null;
  private countdownHideTimer = 0;
  private lastPhaseLabel = '';
  private autoFlash = 0;
  private autoFireTimer = 0.7;
  private beatFireCooldown = 0;

  // Photo playback state.
  private currentPhotoId = '';
  private lastPhotoIndex = 0;
  private photoLayerOpacity = 0;
  private photoUserOpacity = 1;
  private photoTimer = 0;
  private lyricLineCount = 0;
  private photoBlend = 0.8;
  private photoWarmth = 0.65;

  // Layout editor state.
  private editorActive = false;
  private editorIndex = -1;
  private editorPhotoId = '';
  private editorYawDeg = 0;
  private editorYaw = 0;
  private editorYawTarget = 0;
  private editorBgMode: EditorBackgroundMode = 'checker';
  private editorDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    startOffsetX: number;
    startOffsetY: number;
    frameWidth: number;
    frameHeight: number;
  } | null = null;

  constructor() {
    const root = document.getElementById('app');
    const canvas = document.getElementById('scene-canvas');
    if (!root || !(canvas instanceof HTMLCanvasElement)) {
      throw new Error('页面缺少 #app 或 #scene-canvas');
    }
    this.root = root;
    this.canvas = canvas;
    const q = <T extends Element>(selector: string): T => {
      const el = root.querySelector<T>(selector);
      if (!el) throw new Error(`页面缺少必要节点：${selector}`);
      return el;
    };

    initToasts(q('#toasts'));
    this.bootScreen = root.querySelector<HTMLElement>('#boot-screen');

    this.heroEl = q('#hero');
    this.heroYears = q('#hero-years');
    this.heroDesc = q('#hero-desc');
    this.heroEyebrow = q('#hero-eyebrow');
    this.heroOrbYear = q('#hero-orb-year');
    this.brandYear = q('#brand-year');
    this.startBtn = q<HTMLButtonElement>('#btn-start');
    this.startLabel = q('#btn-start-label');
    this.fullscreenBtn = q<HTMLButtonElement>('#btn-fullscreen');
    this.phasePill = q('#phase-pill');
    this.phaseText = q('#phase-text');
    this.dock = q('#dock');
    this.photoCountEl = q('#dock-photo-count');
    this.photoEmptyHint = q('#photo-empty-hint');
    this.countdownLayer = q('#countdown-layer');
    this.countdownNum = q('#countdown-number');
    this.countdownSuffix = q('#countdown-suffix');
    this.countdownYear = q('#countdown-year');
    this.countdownRing = q('#countdown-ring');
    this.bannerEl = q('#newyear-banner');
    this.bannerYear = q('#banner-year');
    this.standbyLayer = q('#standby-layer');
    this.standbyYear = q('#standby-year');
    this.standbyDays = q('#standby-days');
    this.standbyHours = q('#standby-hours');
    this.standbyMins = q('#standby-mins');
    this.standbySecs = q('#standby-secs');
    this.standbyNote = q('#standby-note');
    this.gestureLayer = q('#gesture-preview-layer');
    this.flightHud = root.querySelector<HTMLElement>('#flight-hud');
    this.flightBtn = root.querySelector<HTMLButtonElement>('#btn-fly');

    const width = Math.max(320, window.innerWidth);
    const height = Math.max(320, window.innerHeight);
    const flightPrefs = loadFlightPrefs();
    this.flightPrefs = flightPrefs;
    this.governor = new PerformanceGovernor({
      quality: flightPrefs.quality,
      frameCap: flightPrefs.frameCap,
    });
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(CAMERA_FOV, width / height, 0.1, 900);
    this.camera.position.set(0, CAMERA_FOCUS_Y + 1.1, CAMERA_FOCUS_Z + CAMERA_DISTANCE);
    this.camera.lookAt(0, CAMERA_FOCUS_Y + 0.55, CAMERA_FOCUS_Z);
    this.scene.add(this.camera);

    this.stage = new StageRenderer(this.canvas, this.scene, this.camera);
    const profile = this.governor.getProfile();
    this.stage.setProfile(profile);
    this.baseDpr = this.stage.getStats().baseDpr;
    this.renderDpr = this.stage.dpr;
    this.world = new NightWorld(this.scene, profile);
    this.world.setViewport(width, height, this.renderDpr);
    this.fireworks = new FireworkDirector(this.scene, this.camera);
    this.fireworks.setBudget(derivePyroBudget(profile));
    this.fireworks.onBurst = (light) => {
      const pulse = clamp(0.07 + light.intensity * 0.26, 0.05, 0.52);
      // During the midnight choreography dozens of shells bloom in quick
      // succession; keep their combined fill light shimmering instead of
      // clipping the whole scene to white. The zero-second flash is set
      // explicitly by the new-year cue.
      const inFinale = this.timeline.mode === 'finale';
      const ceiling = inFinale ? 0.74 : 1.5;
      const sustained = inFinale ? pulse * 0.46 : pulse * 0.72;
      const additive = inFinale ? pulse * 0.1 : pulse * 0.16;
      this.autoFlash = Math.min(ceiling, Math.max(this.autoFlash, sustained) + additive);
      this.flashColor.setRGB(
        Math.min(1, 0.55 + light.r * 0.5),
        Math.min(1, 0.55 + light.g * 0.5),
        Math.min(1, 0.55 + light.b * 0.5),
      );
    };
    this.flightInput = new FlightInput(this.canvas, {
      onLockChange: (locked) => {
        this.flightLocked = locked;
        this.root.classList.toggle('is-pointer-locked', locked);
      },
      onExitRequest: () => this.setFlightActive(false),
    });
    this.flightInput.setSensitivity(flightPrefs.sensitivity);
    this.textParticles = new TextParticles(this.scene, this.camera);
    this.photoStage = new PhotoStage(this.scene, this.camera, this.photoManager);
    this.stage.setOverlay(this.photoStage.overlayScene, this.photoStage.overlayCamera);
    this.photoStage.setTransitionPreference(this.settings.transition);
    this.photoStage.setOpacity(0);
    this.photoUserOpacity = this.settings.photoOpacity;
    this.photoBlend = this.settings.photoBlend;
    this.photoWarmth = this.settings.photoWarmth;
    this.syncPhotoLook();

    this.lyricsView = new LyricsView(q('#stage-layers'));

    this.music.setVolume(this.settings.volume);
    this.recognizer = new GestureRecognizer({
      mirror: this.settings.mirrorCamera,
      sensitivity: this.settings.gestureSensitivity,
    });

    this.gestureView = new GestureView({
      onStart: () => this.startGesture(),
      onStop: () => this.stopGesture(),
    });
    this.gestureView.setMirror(this.settings.mirrorCamera);

    this.photoPanel = new PhotoPanel(this.photoManager);
    const editorLaunch = document.createElement('div');
    editorLaunch.className = 'editor-launch';
    editorLaunch.innerHTML = `
      <div>
        <strong>${icon('sliders', 15)} 把回忆摆成喜欢的样子</strong>
        <small>逐张调整缩放、位置、角度，再调整夜景融合、暖光与透明度，支持高对比编辑底预览。</small>
      </div>
      <button type="button" class="btn btn-primary btn-sm" data-open-editor>${icon('sliders', 14)} 进入排版编辑器</button>
    `;
    this.photoPanel.element.prepend(editorLaunch);

    this.musicPanel = new MusicPanel(this.music, {
      onMusicFiles: (files) => this.handleMusicFiles(files),
      onLyricFiles: (files) => this.handleLyricFiles(files),
      onClearLyrics: () => this.clearLyrics(true),
      onBellFile: (file) => this.handleBellFile(file),
      onClearBell: () => this.clearBell(),
      onVolumeChange: (volume) => this.handleSettingsChange({ volume }),
    });
    this.musicPanel.syncVolume();
    this.music.onTrackChange = () => this.musicPanel.update();
    this.music.onPlaybackChange = () => this.musicPanel.update();

    this.settingsPanel = new SettingsPanel(
      this.settings,
      (patch) => this.handleSettingsChange(patch),
      {
        quality: flightPrefs.quality,
        frameCap: flightPrefs.frameCap,
        onQualityChange: (quality) => this.handleQualityChange(quality),
        onFrameCapChange: (frameCap) => this.handleFrameCapChange(frameCap),
      },
    );
    this.syncPerformanceUi(performance.now(), true);

    this.panelHost = new PanelHost(q('#panel'), () => this.closePanels());

    this.editor = new LayoutEditor(q('#editor-layer'), {
      onClose: () => this.closeEditor(),
      onSelect: (index) => this.selectEditorPhoto(index, false),
      onLayoutChange: (id, patch) => {
        if (!this.editorActive) return;
        this.photoStage.setLayout(id, patch);
      },
      onResetPhoto: (id) => {
        if (!this.editorActive) return;
        const layout = this.photoStage.resetLayout(id);
        this.editor.sync(layout, this.getPhotoLook(), this.editorYawDeg);
      },
      onResetAll: () => {
        if (!this.editorActive) return;
        const look = photoLookPreset('integrated');
        this.photoUserOpacity = look.opacity;
        this.photoBlend = look.blend;
        this.photoWarmth = look.warmth;
        this.syncPhotoLook();
        this.savePhotoLook();
        this.photoStage.resetAllLayouts();
        const layout = this.photoStage.getLayout(this.editorPhotoId);
        this.editor.sync(layout, this.getPhotoLook(), this.editorYawDeg);
        toast('已恢复全部照片的默认排版与光效', 'info', 2300);
      },
      onLookChange: (patch) => {
        this.applyPhotoLook(patch);
      },
      onLookPreset: (preset) => {
        this.handlePhotoLookPreset(preset);
      },
      onYawChange: (degrees) => {
        this.editorYawDeg = clamp(degrees, -45, 45);
        this.editorYawTarget = (this.editorYawDeg * Math.PI) / 180;
      },
      onBackgroundMode: (mode) => this.setEditorBackgroundMode(mode),
    });

    hydrateIcons(this.root);
    this.applyUiCopy();
    this.bindCanvasEvents();
    this.bindUiEvents();
    this.photoManager.onChange(() => this.syncPhotosFromManager());
    this.resize();
    this.syncDock();
    this.updateStartButton();
    this.syncBodyClasses();
    this.lastFrameMs = performance.now();
    this.lastRenderedMs = this.lastFrameMs;
    this.rafId = requestAnimationFrame(this.frame);

    (window as unknown as { __newyear?: ShowApp }).__newyear = this;
  }

  // ───────────────────────────── Render loop ─────────────────────────────

  private frame = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.frame);
    if (!this.governor.shouldRender(nowMs)) return;
    const wallDt = Math.max(0.25, nowMs - this.lastFrameMs);
    this.lastFrameMs = nowMs;
    const dt = clamp(wallDt / 1000, 0.0005, 0.1);
    this.time += dt;
    try {
      this.update(dt, nowMs);
      this.camera.updateMatrixWorld();
      this.world.renderMirror(this.stage.renderer, this.camera, this.renderedFrames);
      this.stage.render(dt);
      this.renderedFrames += 1;
      this.governor.recordFrame(wallDt);
      this.fpsEstimate = this.governor.getSnapshot().fps;
      this.syncPerformanceUi(nowMs);
      if (this.governor.consumeChange()) this.applyRenderResolution();
      if (!this.bootDismissed) this.dismissBoot();
    } catch (err) {
      // A single bad frame should never kill the night; log for diagnosis.
      console.error('[newyear] frame error', err);
    }
  };

  private computeBaseDpr(width: number, height: number): number {
    return Math.max(0.6, Math.min(2, window.devicePixelRatio || 1) * Math.sqrt(4_200_000 / Math.max(1, width * height)));
  }

  private applyRenderResolution(): void {
    const width = Math.max(320, window.innerWidth);
    const height = Math.max(320, window.innerHeight);
    const profile = this.governor.getProfile();
    this.stage.setProfile(profile);
    const stats = this.stage.getStats();
    this.baseDpr = stats.baseDpr;
    this.renderDpr = stats.renderDpr;
    this.perfLevel = profile.level === 'low' ? 2 : profile.level === 'medium' ? 1 : 0;
    this.world.setProfile(profile, this.stage.bufferWidth, this.stage.bufferHeight);
    this.world.setViewport(width, height, this.renderDpr);
    this.textParticles.setViewport(height, this.renderDpr);
    this.fireworks.setBudget(derivePyroBudget(profile));
    this.fireworks.setViewport(this.stage.bufferWidth, this.stage.bufferHeight, this.renderDpr, this.camera.fov);
  }

  private dismissBoot(): void {
    this.bootDismissed = true;
    const w = window as unknown as { __newyearReady?: boolean };
    w.__newyearReady = true;
    const boot = this.bootScreen;
    if (!boot) return;
    boot.classList.add('is-done');
    window.setTimeout(() => boot.remove(), 900);
  }

  private update(dt: number, nowMs: number): void {
    this.autoFlash = Math.max(0, this.autoFlash - dt * 2.6);
    this.autoFireTimer -= dt;
    this.beatFireCooldown = Math.max(0, this.beatFireCooldown - dt);
    const beat = this.music.tick(dt, this.settings.beatSensitivity);
    const wasActive = this.timeline.active;

    if (!this.editorActive) {
      if (this.timeline.active) {
        let timelineDt = dt;
        if (this.activeTargetMs !== null && this.showStartedAtMs !== null) {
          const totalSec =
            TIMELINE.INTRO_TOTAL +
            this.timeline.middleDuration +
            TIMELINE.FINALE_FROM_DUCK_TO_FINAL_BELL +
            TIMELINE.CELEBRATE_HOLD +
            TIMELINE.FINALE_SCATTER;
          const expected = clamp((nowMs - this.showStartedAtMs) / 1000, 0, totalSec);
          const actual = this.timelineGlobalElapsed();
          const drift = expected - actual;
          if (drift > 0.02) timelineDt = Math.min(0.5, dt + drift * 0.55);
        }
        const prevMode = this.timeline.mode;
        const events = this.timeline.update(timelineDt);
        if (prevMode !== 'finale' && this.timeline.mode === 'finale') this.onFinaleStart();
        if (events.length) this.handleTimelineEvents(events);
      }
      if (this.countdownPlan) this.tickCountdownPlan();
    }

    const snap = this.timeline.getSnapshot();

    // Update the camera before launching any new fireworks so their targets
    // follow the current view direction.
    this.updateCamera(dt, snap, beat);
    this.applyTextState(snap);
    this.updateFireworks(dt, snap, beat);
    this.updatePhotoPlayback(dt, snap, beat);
    this.updateBackdrop(snap, beat);
    this.updateCountdownBar();
    this.updatePhaseUi(snap, beat);
    this.updateStandbyUi();
    this.syncBodyClasses();

    const nowActive = this.timeline.active;
    if (wasActive !== nowActive) this.updateStartButton();

    const panel = this.panelHost.current;
    if (panel === 'music' && Math.floor(this.time * 5) !== Math.floor((this.time - dt) * 5)) {
      this.musicPanel.update();
    }
  }

  /** Public helper for demos / automated verification: fast-forward the show clock. */
  debugAdvance(seconds: number): void {
    if (this.editorActive || !this.timeline.active) return;
    let left = Math.max(0, seconds);
    while (left > 0 && this.timeline.active) {
      const step = Math.min(0.05, left);
      left -= step;
      const prevMode = this.timeline.mode;
      const events = this.timeline.update(step);
      if (prevMode !== 'finale' && this.timeline.mode === 'finale') this.onFinaleStart();
      if (events.length) this.handleTimelineEvents(events);
    }
  }

  // ───────────────────────────── Time helpers ─────────────────────────────

  private effectiveMiddleDuration(): number {
    if (this.settings.alignWithMusic && this.music.hasTrack && this.music.duration > 0) {
      return clamp(Math.round(this.music.duration), 10, 600);
    }
    return clamp(this.settings.middleDuration, 10, 600);
  }

  private timelineGlobalElapsed(): number {
    if (this.timeline.mode === 'intro') return this.timeline.modeTime;
    if (this.timeline.mode === 'middle') return TIMELINE.INTRO_TOTAL + this.timeline.modeTime;
    if (this.timeline.mode === 'finale') {
      return TIMELINE.INTRO_TOTAL + this.timeline.middleDuration + this.timeline.finaleTime;
    }
    return 0;
  }

  /** Seconds until the new-year instant, or null when no countdown is active. */
  private remainingToNewYear(): number | null {
    if (!this.timeline.active) return null;
    if (this.activeTargetMs !== null) return (this.activeTargetMs - Date.now()) / 1000;
    const preNewYear =
      TIMELINE.INTRO_TOTAL + this.timeline.middleDuration + TIMELINE.FINALE_FROM_DUCK_TO_FINAL_BELL;
    return preNewYear - this.timelineGlobalElapsed();
  }

  // ───────────────────────────── Start / countdown / stop ─────────────────────────────

  private async handleStartClick(): Promise<void> {
    if (this.editorActive) return;
    if (this.timeline.active) {
      this.stopShow();
      return;
    }
    if (this.countdownPlan) {
      this.cancelCountdownPlan(true);
      return;
    }
    try {
      await this.music.unlock();
    } catch {
      /* Audio is optional; the visual ceremony must still run. */
    }
    const dur = this.effectiveMiddleDuration();
    if (this.settings.triggerMode === 'countdown') this.planCountdown(dur);
    else this.beginRitual(dur, null);
  }

  private startRitualForDebug(durationSec = 10): void {
    this.beginRitual(clamp(durationSec, 10, 600), null);
  }

  private planCountdown(durationSec: number): void {
    const now = Date.now();
    let target = computeCountdownTarget(this.settings.targetYear, now);
    const preNewYearMs =
      (TIMELINE.INTRO_TOTAL + durationSec + TIMELINE.FINALE_FROM_DUCK_TO_FINAL_BELL) * 1000;
    let startAt = target.targetMs - preNewYearMs;
    if (startAt <= now + 250) {
      target = computeCountdownTarget(String(target.year + 1), now);
      startAt = target.targetMs - preNewYearMs;
      if (startAt <= now) {
        toast('无法对齐本次倒计时，请稍后重试或调整目标年份', 'error', 4000);
        return;
      }
      toast(`今年完整仪式的入场时间已过，已为你预约 ${target.year} 年跨年`, 'info', 4800);
    }
    this.activeShowYear = target.year;
    this.countdownPlan = { startAt, targetMs: target.targetMs, year: target.year, durationSec };
    this.applyUiCopy();
    this.standbyLayer.classList.add('is-visible');
    this.standbyLayer.setAttribute('aria-hidden', 'false');
    this.updateStandbyUi();
    this.updateStartButton();
    this.syncBodyClasses();
    if (startAt - now < preNewYearMs) {
      toast(`已预约跨年仪式：${fmtDateTime(startAt)} 自动开场`, 'success', 3800);
    }
  }

  private cancelCountdownPlan(notify: boolean): void {
    if (!this.countdownPlan) return;
    this.countdownPlan = null;
    this.hideStandby();
    this.applyUiCopy();
    this.updateStartButton();
    this.syncBodyClasses();
    if (notify) toast('已取消跨年倒计时预约', 'info', 2200);
  }

  private tickCountdownPlan(): void {
    const plan = this.countdownPlan;
    if (!plan) return;
    const now = Date.now();
    if (now >= plan.startAt) {
      if (now - plan.startAt > 15000) {
        // The tab was frozen through the entrance; re-plan the next feasible night.
        this.countdownPlan = null;
        this.hideStandby();
        this.planCountdown(plan.durationSec);
        return;
      }
      this.beginRitual(plan.durationSec, plan.targetMs);
    }
  }

  private beginRitual(durationSec: number, alignedTargetMs: number | null): void {
    if (this.flightActive) this.setFlightActive(false);
    const dur = clamp(durationSec, 10, 600);
    this.closePanels();
    this.countdownPlan = null;
    this.hideStandby();
    this.hideNewYearBanner();
    this.hideCountdown(true);

    this.activeTargetMs = alignedTargetMs;
    const preNewYearSec =
      TIMELINE.INTRO_TOTAL + dur + TIMELINE.FINALE_FROM_DUCK_TO_FINAL_BELL;
    this.showStartedAtMs = alignedTargetMs !== null ? alignedTargetMs - preNewYearSec * 1000 : null;
    this.activeShowYear =
      alignedTargetMs !== null
        ? new Date(alignedTargetMs).getFullYear()
        : extractYear(this.settings.targetYear) ?? new Date().getFullYear() + 1;

    if (alignedTargetMs !== null) {
      this.textParticles.setLabels(String(this.activeShowYear - 1), String(this.activeShowYear));
    } else {
      this.textParticles.setLabels(this.settings.startYear, this.settings.targetYear);
    }
    this.countdownYear.textContent = String(this.activeShowYear);
    this.bannerYear.textContent = String(this.activeShowYear);

    this.fireworks.clear();
    this.fireworks.emission = this.settings.density;
    this.autoFlash = 0;
    this.autoFireTimer = 0.55;
    this.beatFireCooldown = 0;
    this.photoTimer = 0;
    this.photoLayerOpacity = 0;
    this.syncPhotoLook();
    this.photoStage.setOpacity(0);
    this.showPhotoByIndex(0, false);

    this.textParticles.setState({ gather: 0, morph: 0, scatter: 1, reveal: 0, opacity: 1 });
    this.timeline.startIntro(dur);
    this.music.setFadeTarget(1, 1.5);

    this.updateStartButton();
    this.syncBodyClasses();
  }

  private onFinaleStart(): void {
    this.photoTimer = 0;
    this.hideCountdown(false);
    this.music.setFadeTarget(0.32, 0.9);
  }

  private stopShow(): void {
    this.countdownPlan = null;
    this.activeTargetMs = null;
    this.showStartedAtMs = null;
    this.timeline.reset();
    this.fireworks.clear();
    this.hideStandby();
    this.hideCountdown(true);
    this.hideNewYearBanner();
    this.textParticles.setState({ gather: 0, morph: 0, scatter: 0, reveal: 0, opacity: 0 });
    this.photoTimer = 0;
    this.autoFireTimer = 0.45;
    this.music.setFadeTarget(1, 1.2);
    this.applyUiCopy();
    this.updateStartButton();
    this.syncBodyClasses();
    toast('已结束仪式，回到自由漫游', 'info', 2400);
  }

  private finishShowState(): void {
    this.activeTargetMs = null;
    this.showStartedAtMs = null;
    this.hideCountdown(true);
    this.hideNewYearBanner();
    this.photoTimer = 0;
    this.autoFireTimer = 0.45;
    this.music.setFadeTarget(1, 1.5);
    this.applyUiCopy();
    this.updateStartButton();
    this.syncBodyClasses();
    toast('烟花落幕，愿新年如星长明', 'success', 3600);
  }

  private updateStartButton(): void {
    let label: string;
    if (this.timeline.active) label = '结束仪式';
    else if (this.countdownPlan) label = '取消倒计时';
    else if (this.settings.triggerMode === 'countdown') label = '预约跨年倒计时';
    else label = '开始跨年仪式';
    if (this.startLabel.textContent !== label) this.startLabel.textContent = label;
    const danger = this.timeline.active || this.countdownPlan !== null;
    this.startBtn.classList.toggle('is-danger', danger);
  }

  // ───────────────────────────── Timeline events ─────────────────────────────

  private handleTimelineEvents(events: TimelineEvent[]): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'intro-scatter':
          this.fireworks.salvo(4, 0.82, { x: 0, y: 0.08 });
          break;
        case 'middle-start':
          this.photoTimer = 0;
          this.autoFireTimer = Math.min(this.autoFireTimer, 0.35);
          this.showPhotoByIndex(0, false);
          break;
        case 'bell': {
          const idx = ev.bellIndex ?? 0;
          void this.music.playBell();
          // The five chimes are compact ripples building towards midnight.
          // Keep them smaller and airier than the zero-second wall, otherwise
          // fifteen bell blooms are still hanging over the sky when the
          // midnight cue opens and the two volleys wash each other out.
          this.fireworks.implodeAtNdc(0, 0.3, 0.76 + idx * 0.025, 0.56);
          this.fireworks.burstAtNdc(
            idx % 2 === 0 ? -0.11 : 0.11,
            0.33,
            idx % 2 === 0 ? 'ring' : 'double',
            0.5 + idx * 0.012,
            idx % 2 === 0 ? PALETTE_INDEX.gold : PALETTE_INDEX.snow,
            0.46,
          );
          this.autoFlash = Math.max(this.autoFlash, 0.8);
          this.pulseCountdownRing();
          break;
        }
        case 'new-year': {
          // updateFireworks deliberately leaves emission open during the finale
          // (auto-firing is off), so both these instant blooms and every later
          // queued shell are allowed to fire.
          this.fireworks.emission = this.settings.density;
          this.fireworks.playClimax(FINALE_CLIMAX_SHOTS);
          this.autoFlash = 1.8;
          this.music.setFadeTarget(1, 1.4);
          this.showNewYearBanner();
          break;
        }
        case 'morph-start':
          break;
        case 'finale-scatter':
          this.hideNewYearBanner();
          // No new lift-offs here: the last willows and embers fade through
          // this window while the particle year dissolves, handing over to
          // the free night without another sudden volley.
          break;
        case 'show-end':
          this.finishShowState();
          break;
        default:
          break;
      }
    }
  }

  private showNewYearBanner(): void {
    this.bannerYear.textContent = String(this.activeShowYear);
    this.bannerEl.classList.add('is-visible');
    this.bannerEl.setAttribute('aria-hidden', 'false');
  }

  private hideNewYearBanner(): void {
    this.bannerEl.classList.remove('is-visible');
    this.bannerEl.setAttribute('aria-hidden', 'true');
  }

  // ───────────────────────────── Countdown overlay ─────────────────────────────

  private updateCountdownBar(): void {
    if (this.editorActive || !this.timeline.active) {
      if (this.lastCountdownNum !== null || this.countdownLayer.classList.contains('is-visible')) {
        this.hideCountdown(true);
      }
      return;
    }
    const remain = this.remainingToNewYear();
    if (remain === null) return;
    if (remain <= TIMELINE.COUNTDOWN_VISIBLE_SECONDS && remain > -1.2) {
      const num = remain > 0 ? Math.ceil(remain) : 0;
      if (num !== this.lastCountdownNum) {
        this.lastCountdownNum = num;
        this.countdownLayer.classList.add('is-visible');
        this.countdownLayer.setAttribute('aria-hidden', 'false');
        this.countdownNum.textContent = String(num);
        this.countdownSuffix.textContent = num === 0 ? '新年快乐' : '秒';
        this.countdownLayer.classList.toggle('is-zero', num === 0);
        this.countdownNum.classList.remove('is-pop');
        void this.countdownNum.offsetWidth;
        this.countdownNum.classList.add('is-pop');
      }
    } else if (remain > TIMELINE.COUNTDOWN_VISIBLE_SECONDS) {
      if (this.lastCountdownNum !== null) this.hideCountdown(true);
    } else {
      this.hideCountdown(false);
    }
  }

  private hideCountdown(reset: boolean): void {
    this.countdownLayer.classList.remove('is-visible', 'is-zero');
    this.countdownLayer.setAttribute('aria-hidden', 'true');
    if (reset) this.lastCountdownNum = null;
  }

  private pulseCountdownRing(): void {
    if (!this.countdownLayer.classList.contains('is-visible')) return;
    this.countdownRing.classList.remove('is-ring');
    void this.countdownRing.offsetWidth;
    this.countdownRing.classList.add('is-ring');
    window.clearTimeout(this.countdownHideTimer);
    this.countdownHideTimer = window.setTimeout(() => {
      this.countdownRing.classList.remove('is-ring');
    }, 760);
  }

  // ───────────────────────────── Standby ─────────────────────────────

  private updateStandbyUi(): void {
    const plan = this.countdownPlan;
    if (!plan) return;
    const remainMs = Math.max(0, plan.targetMs - Date.now());
    const total = Math.floor(remainMs / 1000);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const year = String(plan.year);
    if (this.standbyYear.textContent !== year) this.standbyYear.textContent = year;
    const vals = [days, hours, mins, secs];
    const els = [this.standbyDays, this.standbyHours, this.standbyMins, this.standbySecs];
    for (let i = 0; i < 4; i++) {
      const text = i === 0 ? String(vals[i]).padStart(2, '0') : pad2(vals[i]);
      if (els[i].textContent !== text) els[i].textContent = text;
    }
    const note = `仪式将在 ${fmtDateTime(plan.startAt)} 自动开始，零点准时敲响钟声。`;
    if (this.standbyNote.textContent !== note) this.standbyNote.textContent = note;
  }

  private hideStandby(): void {
    this.standbyLayer.classList.remove('is-visible');
    this.standbyLayer.setAttribute('aria-hidden', 'true');
  }

  // ───────────────────────────── Camera ─────────────────────────────

  /** Enter or leave the free-flight cockpit. Flying is only available outside the ritual. */
  setFlightActive(active: boolean): void {
    if (active === this.flightActive) {
      if (active) this.flightInput.requestLock();
      return;
    }
    if (active) {
      if (this.editorActive || this.timeline.active || this.countdownPlan) {
        toast('仪式或排版进行中，先回到自由漫游再起飞', 'info', 2600);
        return;
      }
      this.closePanels();
      this.pointerDown = false;
      this.pointerId = -1;
      this.flightActive = true;
      this.flight.setEnabled(true, true);
      this.flightInput.setActive(true);
      this.root.classList.add('is-flight');
      document.body.classList.add('is-flight');
      this.flightInput.requestLock();
      toast('自由飞行 · WASD 移动，鼠标转向，Shift 加速，点击夜空放烟花，Esc 退出', 'success', 4200);
    } else {
      this.flightActive = false;
      this.flightLocked = false;
      this.flightInput.setActive(false);
      this.flight.setEnabled(false);
      this.root.classList.remove('is-flight');
      this.root.classList.remove('is-pointer-locked');
      document.body.classList.remove('is-flight');
      this.camera.fov = CAMERA_FOV;
      this.camera.up.set(0, 1, 0);
      this.camera.updateProjectionMatrix();
      this.fireworks.setViewport(this.stage.bufferWidth, this.stage.bufferHeight, this.renderDpr, this.camera.fov);
      this.autoFireTimer = Math.max(this.autoFireTimer, 0.4);
      toast('已返航 · 回到海湾观景台', 'info', 2200);
    }
    this.root.querySelectorAll<HTMLButtonElement>('[data-flight-toggle]').forEach((btn) => {
      btn.classList.toggle('is-active', this.flightActive);
      btn.setAttribute('aria-pressed', String(this.flightActive));
    });
    this.syncBodyClasses();
  }

  private updateFlightHud(): void {
    if (!this.flightHud) return;
    if (this.time - this.lastHudUpdate < 0.07) return;
    this.lastHudUpdate = this.time;
    const s = this.flight.getState();
    const heading = ((Math.round((s.yaw * 180) / Math.PI) % 360) + 360) % 360;
    const speedEl = this.flightHud.querySelector('#hud-speed');
    const altEl = this.flightHud.querySelector('#hud-alt');
    const hdgEl = this.flightHud.querySelector('#hud-heading');
    const posEl = this.flightHud.querySelector('#hud-pos');
    const stateEl = this.flightHud.querySelector('#hud-state');
    if (speedEl) speedEl.textContent = String(Math.round(s.speed * 3.6));
    if (altEl) altEl.textContent = String(Math.round(s.y));
    if (hdgEl) hdgEl.textContent = String(heading).padStart(3, '0');
    if (posEl) posEl.textContent = `${s.x.toFixed(0)} / ${s.z.toFixed(0)}`;
    if (stateEl) {
      stateEl.textContent = this.flightLocked ? '鼠标已锁定 · 转向自由' : '拖拽画面转向 · 点击进入锁定';
    }
    this.flightHud.classList.toggle('is-boost', s.boost);
    this.flightHud.classList.toggle('is-locked', this.flightLocked);
  }

  private fireFlightShot(ndcX: number, ndcY: number): void {
    if (!this.flightActive) return;
    this.fireworks.launchAt(ndcX, ndcY, pickOne(FIREWORK_KINDS), randRange(1.0, 1.28), pickOne(PALETTE_VALUES));
  }

  private updateCamera(dt: number, snap: TimelineSnapshot, beat: BeatResult): void {
    if (this.editorActive) {
      this.editorYaw = damp(this.editorYaw, this.editorYawTarget, 7, dt);
      this.camera.position.set(
        Math.sin(this.editorYaw) * CAMERA_DISTANCE,
        CAMERA_FOCUS_Y + 0.55 + Math.sin(this.editorYaw * 1.7) * 0.3,
        CAMERA_FOCUS_Z + Math.cos(this.editorYaw) * CAMERA_DISTANCE,
      );
      this.camera.lookAt(0, CAMERA_FOCUS_Y + 0.35, CAMERA_FOCUS_Z);
      this.camera.updateMatrixWorld();
      return;
    }

    if (this.flightActive) {
      const input = this.flightInput.consume(dt);
      this.flight.update(dt, input);
      const view = this.flight.getView();
      this.camera.position.set(view.x, view.y, view.z);
      this.tmpFocus.set(view.x + view.forward[0], view.y + view.forward[1], view.z + view.forward[2]);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.tmpFocus);
      this.camera.rotateZ(view.roll);
      if (Math.abs(this.camera.fov - view.fov) > 0.01) {
        this.camera.fov = view.fov;
        this.camera.updateProjectionMatrix();
        this.fireworks.setViewport(
          this.stage.bufferWidth, this.stage.bufferHeight, this.renderDpr, this.camera.fov,
        );
      }
      this.camera.updateMatrixWorld();
      this.updateFlightHud();
      return;
    }

    const s = this.settings;
    const autoYaw = s.autoRotate ? Math.sin(this.time * 0.12) * 0.1 : 0;
    const targetYaw = clamp(this.dragYaw + autoYaw, -0.72, 0.72);
    this.yaw = damp(this.yaw, targetYaw, this.pointerDown ? 10 : 2.2, dt);
    this.pitch = damp(this.pitch, clamp(this.dragPitch, -0.14, 0.28), 6, dt);
    this.zoom = damp(this.zoom, this.zoomTarget, 5, dt);

    const dist = CAMERA_DISTANCE * this.zoom;
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const breathScale = snap.phase === 'finale-duck' ? 0.1 : 0.28;
    const breath = breathScale * Math.sin(this.time * 0.42);
    const beatPush =
      s.beatSync && this.music.beatDriving ? beat.intensity * 0.22 * (snap.mode === 'free' ? 1 : 0.4) : 0;
    const camX = Math.sin(this.yaw) * cosP * dist + this.pointerNX * 0.45;
    const camY = CAMERA_FOCUS_Y + 1.1 + sinP * dist + breath;
    const camZ = CAMERA_FOCUS_Z + Math.cos(this.yaw) * cosP * dist - beatPush;
    this.camera.position.set(camX, camY, camZ);
    this.tmpFocus.set(
      this.pointerNX * 0.55,
      CAMERA_FOCUS_Y + 0.55 + this.pointerNY * 0.25,
      CAMERA_FOCUS_Z,
    );
    this.camera.lookAt(this.tmpFocus);
    this.camera.updateMatrixWorld();
  }

  // ───────────────────────────── Text state ─────────────────────────────

  private applyTextState(snap: TimelineSnapshot): void {
    if (this.editorActive) {
      this.textParticles.setState({ opacity: 0 });
      return;
    }
    // Intro typesets the new year together with a greeting; the finale keeps
    // the ceremonial year-to-year morph ("2026" -> "2027").
    if (snap.mode === 'intro') {
      const greeting = `${this.activeShowYear} 新年快乐`;
      this.textParticles.setLabels(greeting, greeting);
    } else if (snap.mode === 'finale') {
      this.textParticles.setLabels(String(this.activeShowYear - 1), String(this.activeShowYear));
    }
    let state: Partial<TextVisualState>;
    if (snap.mode === 'intro') {
      if (snap.phase === 'intro-converge') {
        const reveal = clamp(snap.elapsed / TIMELINE.INTRO_CONVERGE, 0, 1) * 0.16;
        state = { gather: snap.gatherProgress, morph: 0, scatter: 0, reveal, opacity: 1 };
      } else if (snap.phase === 'intro-hold') {
        const holdT = clamp(
          (snap.elapsed - TIMELINE.INTRO_CONVERGE) / TIMELINE.INTRO_HOLD,
          0,
          1,
        );
        state = { gather: 1, morph: 0, scatter: 0, reveal: holdT * 1.3, opacity: 1 };
      } else {
        state = { gather: 1, morph: 0, scatter: snap.scatterProgress, reveal: 1.3, opacity: 1 };
      }
    } else if (snap.mode === 'middle') {
      state = { gather: 1, morph: 0, scatter: 1, reveal: 1.3, opacity: 0 };
    } else if (snap.mode === 'finale') {
      if (snap.phase === 'finale-duck') {
        state = { gather: 0, morph: 0, scatter: 1, reveal: 0, opacity: 0 };
      } else if (snap.phase === 'finale-bells') {
        state = {
          gather: snap.gatherProgress,
          morph: snap.morphProgress,
          scatter: 0,
          reveal: 1.3,
          opacity: 1,
        };
      } else if (snap.phase === 'finale-scatter') {
        state = {
          gather: 1,
          morph: 1,
          scatter: snap.scatterProgress,
          reveal: 1.3,
          opacity: 1,
        };
      } else {
        state = { gather: 1, morph: 1, scatter: 0, reveal: 1.3, opacity: 1 };
      }
    } else {
      state = { gather: 0, morph: 0, scatter: 0, reveal: 0, opacity: 0 };
    }
    this.textParticles.setState(state);
  }

  // ───────────────────────────── Fireworks + beat ─────────────────────────────

  private updateFireworks(dt: number, snap: TimelineSnapshot, beat: BeatResult): void {
    const s = this.settings;
    const beatSync = s.beatSync && this.music.beatDriving;
    if (this.editorActive) {
      this.fireworks.emission = 0;
    } else if (snap.mode === 'finale') {
      // Auto-firing stays off (the branch below is skipped), but the authored
      // bell + midnight cue sheets must be allowed to launch and detonate.
      this.fireworks.emission = s.density;
    } else {
      const boost = beatSync ? (beat.strong ? 0.38 : beat.weak ? 0.16 : 0) : 0;
      this.fireworks.emission = s.density * (1 + boost);
      const allowAuto = snap.mode === 'free' || snap.mode === 'middle';
      if (allowAuto && this.autoFireTimer <= 0) {
        this.launchRandomFirework();
        this.autoFireTimer = randRange(0.55, 1.45) / Math.max(0.25, s.density);
      }
      if (beatSync && beat.strong && this.beatFireCooldown <= 0 && allowAuto) {
        this.launchRandomFirework(0.82, 1.12);
        this.beatFireCooldown = 0.32;
      }
    }
    this.fireworks.update(dt, this.time);
    // Particle typography ("2026" -> "2027" / greeting) writes its own buffers.
    this.textParticles.update(this.time);
  }

  private launchRandomFirework(scaleMin = 0.95, scaleMax = 1.25): void {
    const x = randRange(-0.72, 0.72);
    const y = randRange(0.06, 0.62);
    if (Math.random() < 0.22) {
      this.fireworks.salvo(3, randRange(0.65, 0.9), {
        x: clamp(x, -0.6, 0.6),
        y: clamp(y * 0.72, -0.04, 0.46),
      });
    } else {
      this.fireworks.launchAt(
        x,
        y,
        pickOne(FIREWORK_KINDS),
        randRange(scaleMin, scaleMax),
        pickOne(PALETTE_VALUES),
      );
    }
  }

  private launchSkyFirework(clientX: number, clientY: number): void {
    if (this.editorActive) return;
    const snap = this.timeline.getSnapshot();
    if (snap.mode === 'finale') return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this.fireworks.launchAt(ndcX, ndcY, pickOne(FIREWORK_KINDS), randRange(0.95, 1.1), pickOne(PALETTE_VALUES));
    this.autoFlash = Math.max(this.autoFlash, 0.46);
    this.beatFireCooldown = Math.max(this.beatFireCooldown, 0.12);
    this.autoFireTimer = Math.max(this.autoFireTimer, 0.28);
  }

  // ───────────────────────────── Photo playback ─────────────────────────────

  private getPhotoLook(): PhotoLookState {
    return {
      opacity: this.photoUserOpacity,
      blend: this.photoBlend,
      warmth: this.photoWarmth,
    };
  }

  private syncPhotoLook(): void {
    const look = this.getPhotoLook();
    this.photoStage.setUserOpacity(look.opacity);
    this.photoStage.setBlend(look.blend);
    this.photoStage.setWarmth(look.warmth);
  }

  private savePhotoLook(): void {
    const look = this.getPhotoLook();
    this.settings.photoOpacity = look.opacity;
    this.settings.photoBlend = look.blend;
    this.settings.photoWarmth = look.warmth;
    saveSettings(this.settings);
  }

  private applyPhotoLook(patch: Partial<PhotoLookState>): void {
    if (!this.editorActive) return;
    const next = normalizePhotoLook({ ...this.getPhotoLook(), ...patch });
    this.photoUserOpacity = next.opacity;
    this.photoBlend = next.blend;
    this.photoWarmth = next.warmth;
    this.syncPhotoLook();
    this.savePhotoLook();
    this.editor.sync(
      this.photoStage.getLayout(this.editorPhotoId),
      this.getPhotoLook(),
      this.editorYawDeg,
    );
  }

  private handlePhotoLookPreset(preset: PhotoLookPreset): void {
    if (!this.editorActive) return;
    const presetLook = photoLookPreset(preset);
    this.applyPhotoLook({ blend: presetLook.blend, warmth: presetLook.warmth });
    toast(
      preset === 'classic'
        ? '已切换“经典画框”：保留清晰圆角边与原色'
        : '已切换“夜景融合”：照片像被灯火轻轻化开',
      'info',
      2300,
    );
  }

  private updatePhotoPlayback(dt: number, snap: TimelineSnapshot, beat: BeatResult): void {
    const hasPhotos = this.photoManager.count > 0;
    let target = 0;
    if (this.editorActive) target = 1;
    else if (hasPhotos && snap.mode === 'middle') target = 1;

    if (this.editorActive) this.photoLayerOpacity = 1;
    else this.photoLayerOpacity = damp(this.photoLayerOpacity, target, 5, dt);
    this.photoStage.setOpacity(this.photoLayerOpacity);
    this.photoStage.setUserOpacity(this.photoUserOpacity);

    if (!this.editorActive && hasPhotos && snap.mode === 'middle') {
      if (this.photoManager.count > 1) {
        this.photoTimer += dt;
        const interval =
          snap.mode === 'middle' ? this.settings.photoInterval : this.settings.idlePhotoInterval;
        const beatEarly =
          this.settings.beatSync && this.music.beatDriving && beat.strong && this.photoTimer >= interval * 0.65;
        if (this.photoTimer >= interval || beatEarly) this.switchPhotoBy(1);
      } else {
        this.photoTimer = 0;
      }
    }

    const beatGlint = this.settings.beatSync && this.music.beatDriving ? beat.intensity * 0.22 : 0;
    const photoFlash = clamp(this.autoFlash * 0.34 + beatGlint, 0, 1.2);
    this.photoStage.update(dt, this.time, photoFlash, this.flashColor);

    const lyricsAllowed =
      (snap.mode === 'free' || snap.mode === 'middle') && this.music.isPlaying && !this.editorActive;
    this.lyricsView.update(this.music.currentTime, lyricsAllowed);

    const showEmptyHint =
      !this.editorActive && snap.mode === 'middle' && this.photoManager.count === 0;
    this.photoEmptyHint.classList.toggle('is-visible', showEmptyHint);
  }

  private showPhotoByIndex(index: number, animate: boolean): void {
    const items = this.photoManager.items;
    if (!items.length) {
      this.currentPhotoId = '';
      this.lastPhotoIndex = 0;
      return;
    }
    const n = items.length;
    const idx = ((index % n) + n) % n;
    this.lastPhotoIndex = idx;
    this.currentPhotoId = items[idx].id;
    this.photoTimer = 0;
    void this.photoStage.show(idx, animate);
  }

  private switchPhotoBy(delta: number): void {
    const items = this.photoManager.items;
    if (!items.length) return;
    let cur = items.findIndex((item) => item.id === this.currentPhotoId);
    if (cur < 0) cur = clamp(this.lastPhotoIndex, 0, items.length - 1);
    this.showPhotoByIndex(cur + delta, true);
  }

  private syncPhotosFromManager(): void {
    const items = this.photoManager.items;
    this.photoCountEl.textContent = String(items.length);
    if (!items.length) {
      this.photoStage.reset();
      this.currentPhotoId = '';
      this.lastPhotoIndex = 0;
      this.editorIndex = -1;
      this.editorPhotoId = '';
      this.photoTimer = 0;
      if (this.editorActive) this.closeEditor();
      return;
    }
    this.photoStage.retainLayouts(new Set(items.map((item) => item.id)));

    if (this.editorActive) {
      let idx = items.findIndex((item) => item.id === this.editorPhotoId);
      if (idx < 0) idx = clamp(this.editorIndex, 0, items.length - 1);
      this.selectEditorPhoto(idx, false);
      return;
    }

    let idx = items.findIndex((item) => item.id === this.currentPhotoId);
    if (idx < 0) {
      idx = clamp(this.lastPhotoIndex, 0, items.length - 1);
      this.currentPhotoId = items[idx].id;
    }
    this.lastPhotoIndex = idx;
    this.photoTimer = 0;
    void this.photoStage.show(idx, false);
  }

  // ───────────────────────────── Backdrop ─────────────────────────────

  private updateBackdrop(snap: TimelineSnapshot, beat: BeatResult): void {
    if (this.editorActive) {
      const sceneBg = this.editorBgMode === 'scene';
      this.world.setVisible(sceneBg);
      if (sceneBg) this.world.update(this.time, 0, 0, 1, this.flashColor);
      return;
    }
    this.world.setVisible(true);
    let dim = 0;
    let lights = 1;
    if (snap.mode === 'finale') {
      if (snap.phase === 'finale-duck') {
        dim = clamp(snap.dim / 0.86, 0, 1);
      } else if (snap.phase === 'finale-bells') {
        dim = 0.86;
        lights = clamp(1 - (snap.elapsed - TIMELINE.FINALE_DUCK) / 0.7, 0, 1);
      } else if (snap.phase === 'finale-celebrate') {
        dim = snap.dim;
        const celebrateT = snap.elapsed - (TIMELINE.FINALE_DUCK + TIMELINE.BELL_FINAL_OFFSET);
        lights = clamp(celebrateT / 0.8, 0, 1);
      }
    } else if (snap.mode === 'intro') {
      // The particle opening lives on distant text planes; dim the city so the
      // gold typography reads clearly instead of dissolving into window lights.
      dim = 0.66;
    }
    const beatFlash = this.settings.beatSync && this.music.beatDriving ? beat.intensity * 0.36 : 0;
    const flashTotal = clamp(this.autoFlash + beatFlash, 0, 1.8);
    this.world.update(this.time, flashTotal, dim, lights, this.flashColor);
  }

  // ───────────────────────────── UI sync ─────────────────────────────

  private applyUiCopy(): void {
    const s = this.settings;
    this.heroYears.textContent = `${s.startYear} → ${s.targetYear}`;
    this.heroEyebrow.textContent = 'A NIGHT TO REMEMBER · WISH UPON THE SKY';
    this.heroDesc.textContent = `从 ${s.startYear} 的最后一晚，到 ${s.targetYear} 的第一束光。在海风与烟花之间，把这一年的温柔装进照片里。每一个光点，都是想对你说的话。`;
    this.heroOrbYear.textContent = String(extractYear(s.targetYear) ?? s.targetYear);
    this.brandYear.textContent = `${s.targetYear} NEW YEAR`;
    if (!this.timeline.active && !this.countdownPlan) {
      this.activeShowYear = extractYear(s.targetYear) ?? new Date().getFullYear() + 1;
      this.countdownYear.textContent = String(this.activeShowYear);
      this.bannerYear.textContent = String(this.activeShowYear);
      this.textParticles.setLabels(s.startYear, s.targetYear);
    } else if (this.countdownPlan) {
      this.countdownYear.textContent = String(this.countdownPlan.year);
      this.bannerYear.textContent = String(this.countdownPlan.year);
    }
  }

  private syncBodyClasses(): void {
    const body = document.body.classList;
    body.toggle('is-showing', this.timeline.active || this.countdownPlan !== null);
    body.toggle('is-editor', this.editorActive);
    body.toggle('is-checker-bg', this.editorActive && this.editorBgMode === 'checker');
    body.toggle('is-scene-bg', this.editorActive && this.editorBgMode === 'scene');
    body.toggle('is-panel-open', this.panelHost.current !== null);
    body.toggle('is-finale', this.timeline.mode === 'finale');
  }

  private updatePhaseUi(snap: TimelineSnapshot, beat: BeatResult): void {
    let label: string;
    let live = snap.active;
    if (this.editorActive) {
      label = '照片排版编辑器';
      live = true;
    } else if (this.countdownPlan) {
      label = '已预约跨年仪式';
      live = true;
    } else if (snap.mode === 'intro') {
      label = snap.phase === 'intro-hold' ? '开场 · 星轨显影' : snap.phase === 'intro-scatter' ? '开场 · 流光散开' : '开场 · 光点汇聚';
    } else if (snap.mode === 'middle') {
      label =
        this.photoManager.count > 0
          ? `照片长廊 · 第 ${this.lastPhotoIndex + 1} / ${this.photoManager.count} 张`
          : '照片长廊 · 等待导入照片';
    } else if (snap.mode === 'finale') {
      if (snap.phase === 'finale-duck') label = '零点前奏 · 灯火渐暗';
      else if (snap.phase === 'finale-bells') {
        const chime = snap.bellIndex >= 0 ? snap.bellIndex + 1 : 0;
        label = chime > 0 ? `零点钟声 · 第 ${chime} / ${TIMELINE.BELL_COUNT} 声` : '零点钟声 · 静候第一声';
      } else if (snap.phase === 'finale-celebrate') label = `${this.activeShowYear} · 新年快乐`;
      else label = '烟花落幕 · 新年好';
    } else {
      const beatLabel = this.settings.beatSync && this.music.beatDriving && beat.strong ? ' · 节拍同步' : '';
      label = `自由漫游${this.music.isPlaying ? beatLabel : ''}`;
    }
    if (label !== this.lastPhaseLabel) {
      this.lastPhaseLabel = label;
      this.phaseText.textContent = label;
    }
    this.phasePill.classList.toggle('is-live', live);
  }

  private syncDock(): void {
    this.dock.querySelectorAll<HTMLButtonElement>('[data-panel]').forEach((btn) => {
      const active = btn.dataset.panel === this.panelHost.current;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  // ───────────────────────────── Panels ─────────────────────────────

  private openPanel(id: PanelId): void {
    if (this.editorActive) return;
    if (this.panelHost.current === id) {
      this.closePanels();
      return;
    }
    if (this.panelHost.current === 'gesture') this.stopGesture();
    let title = '';
    let content: HTMLElement;
    switch (id) {
      case 'photos':
        title = '照片相册';
        content = this.photoPanel.element;
        break;
      case 'music':
        title = '音乐与歌词';
        content = this.musicPanel.element;
        this.musicPanel.update();
        break;
      case 'gesture':
        title = '手势识别';
        content = this.gestureView.element;
        break;
      case 'settings':
      default:
        title = '设置';
        content = this.settingsPanel.element;
        break;
    }
    this.gestureLayer.classList.remove('is-visible');
    this.gestureLayer.setAttribute('aria-hidden', 'true');
    this.panelHost.open(id, title, content);
    this.syncDock();
    this.syncBodyClasses();
  }

  private closePanels(): void {
    if (this.panelHost.current === 'gesture') this.stopGesture();
    this.gestureLayer.classList.remove('is-visible');
    this.gestureLayer.setAttribute('aria-hidden', 'true');
    if (this.panelHost.current !== null) this.panelHost.close();
    this.syncDock();
    this.syncBodyClasses();
  }

  // ───────────────────────────── Gesture ─────────────────────────────

  private ensureTracker(): HandTracker {
    if (!this.tracker) {
      this.tracker = new HandTracker(this.gestureView.video, {
        onFrame: (hands, nowMs) => this.onHandsFrame(hands, nowMs),
        onState: (state, message) => this.onTrackerState(state, message),
      });
    }
    return this.tracker;
  }

  private startGesture(): void {
    if (this.editorActive) return;
    this.recognizer.setMirror(this.settings.mirrorCamera);
    this.recognizer.setSensitivity(this.settings.gestureSensitivity);
    const tracker = this.ensureTracker();
    void tracker.start();
  }

  private stopGesture(): void {
    this.tracker?.stop();
    this.recognizer.reset();
  }

  private onTrackerState(state: TrackerState, message: string): void {
    this.gestureView.setState(state, message);
    if (state === 'denied' || state === 'notfound' || state === 'busy' || state === 'unsupported' || state === 'error') {
      this.recognizer.reset();
      toast(message, 'info', 3000);
    }
  }

  private onHandsFrame(hands: HandInput[], nowMs: number): void {
    if (this.disposed) return;
    const snapshot = this.recognizer.update(hands, nowMs);
    this.gestureView.draw(hands, snapshot);
    if (this.editorActive || this.panelHost.current !== 'gesture') return;
    this.applyGestureEvents(snapshot.events);
  }

  private applyGestureEvents(events: GestureEvent[]): void {
    for (const ev of events) {
      const ndcX = clamp(ev.x * 2 - 1, -0.86, 0.86);
      const ndcY = clamp(1 - ev.y * 2, -0.08, 0.78);
      switch (ev.type) {
        case 'shoot':
          this.fireworks.launchAt(ndcX, ndcY, pickOne(FIREWORK_KINDS), 1, pickOne(PALETTE_VALUES));
          this.autoFlash = Math.max(this.autoFlash, 0.5);
          break;
        case 'fist':
          this.fireworks.salvo(3, 0.75, { x: ndcX, y: clamp(ndcY, -0.04, 0.6) });
          this.autoFlash = Math.max(this.autoFlash, 0.36);
          break;
        case 'fistRelease':
          this.fireworks.salvo(9, 1.05, { x: ndcX, y: clamp(ndcY, -0.04, 0.6) });
          this.autoFlash = Math.max(this.autoFlash, 0.72);
          break;
        case 'swipeLeft':
          this.switchPhotoBy(-1);
          break;
        case 'swipeRight':
          this.switchPhotoBy(1);
          break;
        case 'heart':
          this.fireworks.salvo(6, 0.9, { x: ndcX, y: clamp(ndcY, -0.04, 0.6) });
          this.fireworks.launchAt(ndcX, ndcY + 0.08, 'heart', 1.25, PALETTE_INDEX.rose);
          this.autoFlash = Math.max(this.autoFlash, 0.65);
          break;
        default:
          break;
      }
    }
  }

  // ───────────────────────────── Layout editor ─────────────────────────────

  // Direct manipulation inside the framing editor: grab the photo print and
  // drag to pan its crop. Deltas are normalised by the on-screen frame size so
  // the image tracks the pointer at every zoom level and window size.
  private onEditorPointerDown(event: PointerEvent): void {
    if (!this.editorActive || this.editorDrag) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('button, input, select, textarea, a, label, .editor-card, .editor-film, .editor-top, .panel, .toast')
    ) {
      return;
    }
    if (!this.editorPhotoId) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const frame = this.photoStage.getFrameRectPixels(rect.width, rect.height);
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const pad = 28;
    const inside =
      Math.abs(x - frame.centerX) <= frame.width / 2 + pad &&
      Math.abs(y - frame.centerY) <= frame.height / 2 + pad;
    if (!inside) return;
    const layout = this.photoStage.getLayout(this.editorPhotoId);
    this.editorDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffsetX: layout.offsetX,
      startOffsetY: layout.offsetY,
      frameWidth: Math.max(1, frame.width),
      frameHeight: Math.max(1, frame.height),
    };
    document.body.classList.add('is-dragging-photo');
    event.preventDefault();
  }

  private onEditorPointerMove(event: PointerEvent): void {
    const drag = this.editorDrag;
    if (!this.editorActive || !drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const next = this.photoStage.setLayout(this.editorPhotoId, {
      offsetX: drag.startOffsetX + dx / drag.frameWidth,
      offsetY: drag.startOffsetY - dy / drag.frameHeight,
    });
    this.editor.sync(next, this.getPhotoLook(), this.editorYawDeg);
  }

  private onEditorPointerUp(event: PointerEvent): void {
    if (this.editorDrag && event.pointerId === this.editorDrag.pointerId) this.endEditorDrag();
  }

  private endEditorDrag(): void {
    if (!this.editorDrag) return;
    this.editorDrag = null;
    document.body.classList.remove('is-dragging-photo');
  }

  private openEditor(): void {
    if (this.editorActive) return;
    if (this.flightActive) this.setFlightActive(false);
    if (!this.photoManager.count) {
      toast('先导入一张照片，再进入排版编辑器', 'info', 2600);
      return;
    }
    this.closePanels();
    if (this.countdownPlan) {
      this.cancelCountdownPlan(false);
      toast('已暂停跨年预约，退出排版后请重新预约', 'info', 3200);
    }
    const items = this.photoManager.items;
    let idx = items.findIndex((item) => item.id === this.currentPhotoId);
    if (idx < 0) idx = clamp(this.lastPhotoIndex, 0, items.length - 1);
    this.editorActive = true;
    this.editorIndex = idx;
    this.editorPhotoId = items[idx].id;
    this.currentPhotoId = this.editorPhotoId;
    this.lastPhotoIndex = idx;
    this.editorBgMode = 'checker';
    this.editorYawDeg = 0;
    this.editorYaw = 0;
    this.editorYawTarget = 0;
    this.photoLayerOpacity = 1;
    this.syncPhotoLook();
    this.photoStage.setOpacity(1);
    void this.photoStage.show(idx, false);
    this.world.setVisible(false);
    this.fireworks.setVisible(false);
    this.fireworks.emission = 0;
    this.photoStage.setCheckerBackdrop(true);
    this.stage.setClarityMode(true);
    this.textParticles.setState({ opacity: 0 });
    this.lyricsView.update(0, false);
    this.editor.open(
      items,
      idx,
      this.photoStage.getLayout(this.editorPhotoId),
      this.getPhotoLook(),
      this.editorYawDeg,
      this.editorBgMode,
    );
    this.syncBodyClasses();
    this.updateStartButton();
  }

  private closeEditor(): void {
    if (!this.editorActive) return;
    this.endEditorDrag();
    this.editorActive = false;
    this.editor.close();
    this.world.setVisible(true);
    this.fireworks.setVisible(true);
    this.photoStage.setCheckerBackdrop(false);
    this.stage.setClarityMode(false);
    this.editorBgMode = 'checker';
    this.autoFireTimer = Math.max(this.autoFireTimer, 0.4);
    this.syncBodyClasses();
    this.updateStartButton();
  }

  private selectEditorPhoto(index: number, animate: boolean): void {
    const items = this.photoManager.items;
    if (!items.length) return;
    const n = items.length;
    const idx = ((index % n) + n) % n;
    const id = items[idx].id;
    this.editorIndex = idx;
    this.editorPhotoId = id;
    this.currentPhotoId = id;
    this.lastPhotoIndex = idx;
    this.photoTimer = 0;
    this.photoLayerOpacity = 1;
    this.photoStage.setOpacity(1);
    void this.photoStage.show(idx, animate);
    this.editor.setSelection(
      items,
      idx,
      this.photoStage.getLayout(id),
      this.getPhotoLook(),
      this.editorYawDeg,
    );
  }

  private setEditorBackgroundMode(mode: EditorBackgroundMode): void {
    if (!this.editorActive) return;
    this.editorBgMode = mode;
    this.editor.setBackgroundMode(mode);
    this.world.setVisible(mode === 'scene');
    this.photoStage.setCheckerBackdrop(mode === 'checker');
    this.stage.setClarityMode(mode === 'checker');
    if (mode === 'scene') this.world.update(this.time, 0, 0, 1, this.flashColor);
    this.syncBodyClasses();
  }

  // ───────────────────────────── Music / lyrics callbacks ─────────────────────────────

  private async handleMusicFiles(files: File[]): Promise<void> {
    const file = files.find((f) => isSupportedAudio(f));
    if (!file) throw new Error('请选择 MP3 / WAV / OGG / M4A / AAC / FLAC 音频文件。');
    try {
      await this.music.loadTrack(file);
      this.music.setVolume(this.settings.volume);
    } catch (err) {
      const code = (err as Error)?.message ?? '';
      if (code === 'UNSUPPORTED_AUDIO') throw new Error('不支持这个音频格式，请选择常见音乐文件。');
      if (code === 'AUDIO_TIMEOUT') throw new Error('音乐读取超时，请换一个音频文件再试。');
      throw new Error('无法解码这段音乐，请换一个 MP3 / WAV / OGG 文件。');
    }
    this.clearLyrics(false);
    this.musicPanel.setLyricStatus('尚未导入歌词，可选择同名的 .lrc 文件。', false);
    if (this.settings.alignWithMusic) {
      const aligned = clamp(Math.round(this.music.duration), 10, 600);
      this.settings.middleDuration = aligned;
      saveSettings(this.settings);
      this.settingsPanel.sync(this.settings);
    }
    this.musicPanel.update();
    try {
      await this.music.play();
      toast(`正在播放：${file.name}`, 'success', 2600);
    } catch {
      toast('音乐已载入，点击播放即可开始', 'info', 2800);
    }
    this.musicPanel.update();
  }

  private async handleLyricFiles(files: File[]): Promise<void> {
    const picked = files.slice(0, 2);
    if (!picked.length) throw new Error('请选择 .lrc 歌词文件。');
    let contents: string[];
    try {
      contents = await Promise.all(picked.map((f) => f.text()));
    } catch {
      throw new Error('无法读取歌词文件，请重试。');
    }
    let parsed: ReturnType<typeof parseLrcFiles>;
    try {
      parsed = parseLrcFiles(contents);
    } catch {
      throw new Error('歌词文件解析失败，请检查 LRC 格式。');
    }
    if (!parsed.lines.length) throw new Error('没有找到带时间戳的歌词，请检查 LRC 格式。');
    this.lyricsView.setLines(parsed.lines);
    this.lyricLineCount = parsed.lines.length;
    const name = picked.map((f) => f.name).join(' + ').slice(0, 140);
    this.settings.lrcName = name;
    saveSettings(this.settings);
    this.musicPanel.setLyricStatus(`已导入 ${parsed.lines.length} 行歌词：${name}`, true);
    this.musicPanel.update();
    toast(`已导入 ${parsed.lines.length} 行歌词${picked.length > 1 ? '（含双语对照）' : ''}`, 'success', 2800);
  }

  private clearLyrics(notify: boolean): void {
    this.lyricsView.clear();
    this.lyricLineCount = 0;
    this.settings.lrcName = '';
    saveSettings(this.settings);
    this.musicPanel.setLyricStatus('尚未导入歌词，可选择 .lrc 文件。', false);
    if (notify) {
      this.musicPanel.update();
      toast('已清除歌词', 'info', 1900);
    }
  }

  private async handleBellFile(file: File): Promise<void> {
    try {
      await this.music.loadBellFile(file);
    } catch (err) {
      const code = (err as Error)?.message ?? '';
      if (code === 'UNSUPPORTED_BELL') throw new Error('请选择 MP3 / WAV / OGG 等音频作为钟声。');
      throw new Error('钟声音频解码失败，请换一个文件。');
    }
    this.settings.bellName = file.name;
    saveSettings(this.settings);
    this.musicPanel.update();
    toast(`已自定义零点钟声：${file.name}`, 'success', 2800);
  }

  private clearBell(): void {
    this.music.clearBellFile();
    this.settings.bellName = '';
    saveSettings(this.settings);
    this.musicPanel.update();
    toast('已恢复内置合成钟声', 'info', 2200);
  }

  // ───────────────────────────── Settings ─────────────────────────────

  private handleSettingsChange(patch: Partial<Settings>): void {
    const prev = this.settings;
    let next = normalizeSettings({ ...prev, ...patch });
    let alignedChanged = false;
    if (patch.alignWithMusic === true && next.alignWithMusic && this.music.hasTrack) {
      const aligned = clamp(Math.round(this.music.duration), 10, 600);
      if (aligned !== next.middleDuration) {
        next.middleDuration = aligned;
        alignedChanged = true;
      }
    }
    Object.assign(this.settings, next);

    const planRelevant =
      'targetYear' in patch ||
      'triggerMode' in patch ||
      ('middleDuration' in patch && patch.middleDuration !== prev.middleDuration) ||
      ('alignWithMusic' in patch && patch.alignWithMusic !== prev.alignWithMusic) ||
      alignedChanged;
    const yearChanged = 'startYear' in patch || 'targetYear' in patch;

    if ('volume' in patch) {
      this.music.setVolume(this.settings.volume);
      this.musicPanel.syncVolume();
    }
    if ('transition' in patch) this.photoStage.setTransitionPreference(this.settings.transition);
    if ('photoOpacity' in patch || 'photoBlend' in patch || 'photoWarmth' in patch) {
      this.photoUserOpacity = this.settings.photoOpacity;
      this.photoBlend = this.settings.photoBlend;
      this.photoWarmth = this.settings.photoWarmth;
      this.syncPhotoLook();
      if (this.editorActive) {
        this.editor.sync(
          this.photoStage.getLayout(this.editorPhotoId),
          this.getPhotoLook(),
          this.editorYawDeg,
        );
      }
    }
    if ('mirrorCamera' in patch) {
      this.gestureView.setMirror(this.settings.mirrorCamera);
      this.recognizer.setMirror(this.settings.mirrorCamera);
    }
    if ('gestureSensitivity' in patch) this.recognizer.setSensitivity(this.settings.gestureSensitivity);

    if (alignedChanged) this.settingsPanel.sync(this.settings);
    saveSettings(this.settings);

    if (planRelevant && this.countdownPlan) {
      this.cancelCountdownPlan(false);
      toast('设置已更新，请重新预约跨年仪式', 'info', 3200);
    }
    if (yearChanged || !this.countdownPlan) this.applyUiCopy();
    if (this.timeline.active && yearChanged) toast('年份已更新，将在下一次开演时生效', 'info', 2600);
    this.updateStartButton();
  }

  private handleQualityChange(quality: FlightQuality): void {
    this.governor.setQuality(quality);
    this.applyRenderResolution();
    this.governor.consumeChange();
    this.flightPrefs.quality = quality;
    saveFlightPrefs(this.flightPrefs);
    this.syncPerformanceUi(performance.now(), true);
  }

  private handleFrameCapChange(frameCap: FlightFrameCap): void {
    this.governor.setFrameCap(frameCap);
    this.flightPrefs.frameCap = frameCap;
    saveFlightPrefs(this.flightPrefs);
    this.syncPerformanceUi(performance.now(), true);
  }

  private syncPerformanceUi(nowMs: number, force = false): void {
    if (!force && nowMs - this.lastPerfUiMs < 500) return;
    this.lastPerfUiMs = nowMs;
    const snap = this.governor.getSnapshot();
    this.settingsPanel.setPerformanceStatus(snap.level, this.fpsEstimate, snap.setting);
  }

  // ───────────────────────────── Input binding ─────────────────────────────

  private bindUiEvents(): void {
    this.startBtn.addEventListener('click', () => void this.handleStartClick());
    this.root.querySelectorAll<HTMLButtonElement>('[data-flight-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => this.setFlightActive(!this.flightActive));
    });
    this.root.querySelector<HTMLButtonElement>('[data-exit-flight]')?.addEventListener('click', () => {
      this.setFlightActive(false);
    });
    const openPhotos = this.root.querySelector<HTMLButtonElement>('#btn-open-photos');
    openPhotos?.addEventListener('click', () => this.openPanel('photos'));
    const layoutBtn = this.root.querySelector<HTMLButtonElement>('#btn-layout');
    layoutBtn?.addEventListener('click', () => this.openEditor());
    this.fullscreenBtn.addEventListener('click', () => void this.toggleFullscreen());
    this.dock.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-panel]');
      if (!btn) return;
      const id = btn.dataset.panel as PanelId | undefined;
      if (id === 'photos' || id === 'music' || id === 'gesture' || id === 'settings') this.openPanel(id);
    });
    this.photoPanel.element.addEventListener('click', (event) => {
      if (!(event.target as HTMLElement).closest('[data-open-editor]')) return;
      event.preventDefault();
      this.openEditor();
    });
    const cancelPlan = this.standbyLayer.querySelector<HTMLButtonElement>('[data-cancel-plan]');
    cancelPlan?.addEventListener('click', () => this.cancelCountdownPlan(true));
    document.addEventListener('fullscreenchange', () => this.updateFullscreenButton());
    window.addEventListener('keydown', (event) => this.onKeyDown(event));
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('pointerdown', (event) => this.onEditorPointerDown(event), true);
    window.addEventListener('pointermove', (event) => this.onEditorPointerMove(event), { passive: false });
    window.addEventListener('pointerup', (event) => this.onEditorPointerUp(event));
    window.addEventListener('pointercancel', (event) => this.onEditorPointerUp(event));

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.lastFrameMs = performance.now();
        this.governor.resetTiming();
      }
    });
  }

  private bindCanvasEvents(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (event) => {
      if (this.editorActive) return;
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      if (this.flightActive) {
        if (document.pointerLockElement === c) {
          this.fireFlightShot(0, 0.07);
        } else {
          const rect = c.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            const ny = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
            this.fireFlightShot(nx, ny);
          }
        }
        return;
      }
      this.pointerDown = true;
      this.pointerId = event.pointerId;
      this.dragMoved = false;
      this.dragStartX = event.clientX;
      this.dragStartY = event.clientY;
      this.lastPointerX = event.clientX;
      this.lastPointerY = event.clientY;
      this.dragStartTime = performance.now();
      this.dragStartYaw = this.dragYaw;
      this.dragStartPitch = this.dragPitch;
      try {
        c.setPointerCapture(event.pointerId);
      } catch {
        /* pointer capture can be unavailable for synthetic events */
      }
      this.updatePointerNdc(event.clientX, event.clientY);
    });
    c.addEventListener('pointermove', (event) => {
      if (this.editorActive) return;
      if (this.flightActive) return;
      this.updatePointerNdc(event.clientX, event.clientY);
      if (!this.pointerDown || event.pointerId !== this.pointerId) return;
      const dx = event.clientX - this.dragStartX;
      const dy = event.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 7) this.dragMoved = true;
      if (this.dragMoved) {
        const speed = this.settings.viewSpeed;
        this.dragYaw = clamp(this.dragStartYaw - dx * 0.0032 * speed, -0.62, 0.62);
        this.dragPitch = clamp(this.dragStartPitch + dy * 0.0022 * speed, -0.12, 0.26);
      }
      this.lastPointerX = event.clientX;
      this.lastPointerY = event.clientY;
    });
    const finishPointer = (event: PointerEvent, allowClick: boolean): void => {
      if (this.flightActive) return;
      if (!this.pointerDown || event.pointerId !== this.pointerId) return;
      this.pointerDown = false;
      this.pointerId = -1;
      try {
        c.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      if (allowClick && !this.dragMoved && performance.now() - this.dragStartTime < 550) {
        this.launchSkyFirework(event.clientX, event.clientY);
      }
    };
    c.addEventListener('pointerup', (event) => finishPointer(event, true));
    c.addEventListener('pointercancel', (event) => finishPointer(event, false));
    c.addEventListener('pointerleave', () => {
      if (!this.pointerDown) {
        this.pointerNX = 0;
        this.pointerNY = 0;
      }
    });
    c.addEventListener(
      'wheel',
      (event) => {
        if (this.editorActive || this.flightActive) return;
        event.preventDefault();
        const factor = Math.exp(event.deltaY * 0.0012 * this.settings.viewSpeed);
        this.zoomTarget = clamp(this.zoomTarget * factor, 0.55, 1.65);
      },
      { passive: false },
    );
  }

  private updatePointerNdc(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointerNX = clamp(((clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    this.pointerNY = clamp(-(((clientY - rect.top) / rect.height) * 2 - 1), -1, 1);
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.editorActive) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeEditor();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.selectEditorPhoto(this.editorIndex - 1, true);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.selectEditorPhoto(this.editorIndex + 1, true);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (this.panelHost.current) this.closePanels();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.code === 'KeyF' && !this.timeline.active && !this.countdownPlan && !event.repeat) {
      event.preventDefault();
      this.setFlightActive(!this.flightActive);
      return;
    }
    if (this.flightActive) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.switchPhotoBy(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.switchPhotoBy(1);
    }
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (!document.fullscreenElement) await this.root.requestFullscreen();
      else await document.exitFullscreen();
    } catch {
      toast('当前环境不支持全屏显示', 'info', 2200);
    }
    this.updateFullscreenButton();
  }

  private updateFullscreenButton(): void {
    const full = Boolean(document.fullscreenElement);
    this.fullscreenBtn.innerHTML = icon(full ? 'minimize' : 'maximize', 18);
    this.fullscreenBtn.title = full ? '退出全屏' : '进入全屏';
    this.fullscreenBtn.setAttribute('aria-label', full ? '退出全屏' : '进入全屏');
  }

  private resize(): void {
    const width = Math.max(320, window.innerWidth);
    const height = Math.max(320, window.innerHeight);
    this.stage.resize(width, height, window.devicePixelRatio || 1);
    this.baseDpr = this.stage.getStats().baseDpr;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.applyRenderResolution();
  }

  // ───────────────────────────── Introspection / teardown ─────────────────────────────

  getDebugState(): Record<string, unknown> {
    const snap = this.timeline.getSnapshot();
    return {
      mode: snap.mode,
      phase: snap.phase,
      modeTime: this.timeline.modeTime,
      finaleTime: snap.elapsed,
      timelineActive: this.timeline.active,
      middleDuration: this.timeline.middleDuration,
      activeTargetMs: this.activeTargetMs,
      plan: this.countdownPlan ? { ...this.countdownPlan } : null,
      countdownNum: this.lastCountdownNum,
      countdownText: this.countdownNum.textContent,
      bannerVisible: this.bannerEl.classList.contains('is-visible'),
      bannerYear: this.bannerYear.textContent,
      standbyVisible: this.standbyLayer.classList.contains('is-visible'),
      photos: this.photoManager.count,
      currentPhotoId: this.currentPhotoId,
      currentLayout: this.currentPhotoId ? this.photoStage.getLayout(this.currentPhotoId) : null,
      photoLayerOpacity: this.photoLayerOpacity,
      userOpacity: this.photoUserOpacity,
      photoBlend: this.photoBlend,
      photoWarmth: this.photoWarmth,
      photoLook: this.getPhotoLook(),
      stagePhotoBlend: this.photoStage.blend,
      stagePhotoWarmth: this.photoStage.warmth,
      photoStageIndex: this.photoStage.currentIndex,
      renderDpr: this.renderDpr,
      baseDpr: this.baseDpr,
      perfLevel: this.perfLevel,
      fpsEstimate: this.fpsEstimate,
      renderedFrames: this.renderedFrames,
      photosTargetOpacity: this.photoStage.opacity,
      editorActive: this.editorActive,
      editorIndex: this.editorIndex,
      editorPhotoId: this.editorPhotoId,
      editorYawDeg: this.editorYawDeg,
      editorBgMode: this.editorBgMode,
      editorOpen: this.editor.isOpen,
      yaw: this.yaw,
      pitch: this.pitch,
      zoom: this.zoom,
      pointerNdc: [this.pointerNX, this.pointerNY],
      particles: this.fireworks.particleCount,
      burstsFired: this.fireworks.burstsFired,
      climaxShots: this.fireworks.climaxShots,
      climaxPending: this.fireworks.pendingCount,
      textParticles: this.textParticles.getDiagnostics(),
      reflections: this.fireworks.reflectionCountNow,
      hasTrack: this.music.hasTrack,
      isPlaying: this.music.isPlaying,
      trackName: this.music.trackName,
      lyricLines: this.lyricLineCount,
      panel: this.panelHost.current,
      gestureRunning: this.tracker?.state === 'running',
      settings: { ...this.settings },
      flightPrefs: { ...this.flightPrefs },
      viewport: [window.innerWidth, window.innerHeight],
      bootDismissed: this.bootDismissed,
      flightActive: this.flightActive,
      flightLocked: this.flightLocked,
      flight: this.flight.getState(),
      renderStats: this.stage.getStats(),
      worldStats: this.world.getStats(),
      pyroStats: this.fireworks.stats,
      governor: this.governor.getSnapshot(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.clearTimeout(this.countdownHideTimer);
    this.stopGesture();
    this.fireworks.clear();
    this.fireworks.dispose();
    this.world.dispose();
    this.flightInput.dispose();
    this.textParticles.dispose();
    this.photoStage.dispose();
    this.photoManager.dispose();
    this.stage.dispose();
  }
}
