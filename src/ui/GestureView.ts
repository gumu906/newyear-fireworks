import type { HandInput, GestureSnapshot, GestureEventType } from '../gestures/GestureRecognizer';
import type { TrackerState } from '../gestures/HandTracker';
import { icon } from './icons';

const CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const POSE_LABEL: Record<string, string> = {
  none: '等待手掌入镜',
  open: '张开手掌',
  fist: '握拳蓄力',
  point: '食指指向 · 蓄力发射',
  pinch: '捏合',
  unknown: '识别中',
};

const EVENT_LABEL: Partial<Record<GestureEventType, string>> = {
  shoot: '发射烟花',
  fist: '握拳蓄力',
  fistRelease: '松开 · 齐射！',
  swipeLeft: '向左滑 · 上一张',
  swipeRight: '向右滑 · 下一张',
  heart: '双手张开 · 爱心烟花',
};

/**
 * Gesture control panel body: local camera stage (mirrored), hand skeleton,
 * pose/progress overlays, start/stop controls and a text legend.
 */
export class GestureView {
  readonly element: HTMLDivElement;
  readonly video: HTMLVideoElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly stage: HTMLDivElement;
  private readonly statusEl: HTMLElement;
  private readonly poseEl: HTMLElement;
  private readonly eventEl: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly stopBtn: HTMLButtonElement;
  private readonly startLabel: HTMLElement;
  private readonly stopLabel: HTMLElement;
  private readonly liveDot: HTMLElement;
  private state: TrackerState = 'idle';
  private mirror = true;
  private lastHands: HandInput[] = [];
  private lastSnapshot: GestureSnapshot | null = null;
  private eventTimer = 0;

  constructor(private readonly callbacks: { onStart: () => void; onStop: () => void }) {
    this.element = document.createElement('div');
    this.element.className = 'gesture-view';
    this.element.innerHTML = `
      <div class="gesture-stage" data-stage>
        <video class="gesture-video" playsinline muted></video>
        <canvas class="gesture-canvas" width="640" height="480" aria-label="手势摄像头预览"></canvas>
        <div class="gesture-placeholder" data-placeholder>
          <span class="placeholder-ring">${icon('hand', 34)}</span>
          <strong data-start-label>开启手势识别</strong>
          <small>摄像头画面只在本机实时处理，不录制、不上传。</small>
        </div>
        <div class="gesture-live-badge"><i data-live-dot></i><span data-pose>等待开启</span></div>
        <div class="gesture-event" data-event></div>
      </div>
      <p class="gesture-status" data-status>点击下方按钮并允许使用摄像头。</p>
      <div class="gesture-buttons">
        <button class="btn btn-primary btn-sm" data-start type="button">${icon('hand', 16)} <span data-start-label>开启手势识别</span></button>
        <button class="btn btn-ghost btn-sm" data-stop type="button" disabled>${icon('stop', 15)} <span data-stop-label>关闭摄像头</span></button>
      </div>
      <div class="gesture-fallback">
        <strong>${icon('info', 16)} 手势与鼠标可随时混用</strong>
        <p>摄像头不可用时会自动切换为鼠标 / 触控：点击夜空发射烟花，拖动旋转视角，滚轮缩放，左右方向键切换照片。</p>
      </div>
      <div class="gesture-legend">
        <h4>手势速查</h4>
        <ul>
          <li><span>☝️</span><div><b>食指指向</b><small>保持约半秒，在指尖处发射一枚烟花；每次指向发射一枚。</small></div></li>
          <li><span>✊</span><div><b>握拳</b><small>握拳蓄力，再张开手掌触发齐射；保持握拳也会持续发射。</small></div></li>
          <li><span>👋</span><div><b>张开手掌左右挥动</b><small>快速左滑 / 右滑切换上一张 / 下一张照片。</small></div></li>
          <li><span>🙌</span><div><b>双手张开</b><small>释放一枚爱心烟花（约 4 秒冷却）。</small></div></li>
        </ul>
      </div>
    `;
    const q = <T extends HTMLElement>(sel: string) => this.element.querySelector(sel) as T;
    this.video = q<HTMLVideoElement>('.gesture-video');
    this.canvas = q<HTMLCanvasElement>('.gesture-canvas');
    this.ctx = this.canvas.getContext('2d')!;
    this.stage = q('[data-stage]');
    this.statusEl = q('[data-status]');
    this.poseEl = q('[data-pose]');
    this.eventEl = q('[data-event]');
    this.startBtn = q<HTMLButtonElement>('[data-start]');
    this.stopBtn = q<HTMLButtonElement>('[data-stop]');
    this.liveDot = q('[data-live-dot]');
    this.startLabel = this.startBtn.querySelector('[data-start-label]') as HTMLElement;
    this.stopLabel = this.stopBtn.querySelector('[data-stop-label]') as HTMLElement;
    this.startBtn.addEventListener('click', () => {
      if (this.state !== 'running' && this.state !== 'loading') this.callbacks.onStart();
    });
    this.stopBtn.addEventListener('click', () => this.callbacks.onStop());
    this.setState('idle', '点击下方按钮并允许使用摄像头。');
  }

  setMirror(mirror: boolean): void {
    this.mirror = mirror;
    this.redraw();
  }

  setState(state: TrackerState, message: string): void {
    this.state = state;
    this.statusEl.textContent = message;
    this.startLabel.textContent = state === 'loading' ? '正在开启…' : state === 'running' ? '手势识别中' : '开启手势识别';
    const busy = state === 'loading';
    const running = state === 'running';
    this.startBtn.disabled = running || busy;
    this.stopBtn.disabled = !(running || busy);
    this.stopLabel.textContent = busy ? '取消' : '关闭摄像头';
    this.stage.classList.toggle('is-running', running);
    this.stage.classList.toggle('is-loading', busy);
    this.liveDot.classList.toggle('is-live', running);
    if (!running) {
      this.poseEl.textContent = POSE_LABEL.none;
      const label = this.stage.querySelector('[data-start-label]') as HTMLElement;
      label.textContent = busy ? '正在准备摄像头…' : '开启手势识别';
    }
    this.redraw();
  }

  /** Called by ShowApp after the recognizer processed a camera frame. */
  draw(hands: HandInput[], snapshot: GestureSnapshot): void {
    this.lastHands = hands;
    this.lastSnapshot = snapshot;
    if (this.state !== 'running') return;
    this.poseEl.textContent = snapshot.present ? POSE_LABEL[snapshot.pose] ?? '识别中' : POSE_LABEL.none;
    for (const ev of snapshot.events) this.flashEvent(EVENT_LABEL[ev.type] ?? ev.type);
    this.redraw();
  }

  flashEvent(text: string): void {
    this.eventEl.textContent = text;
    this.eventEl.classList.remove('is-visible');
    void this.eventEl.offsetWidth;
    this.eventEl.classList.add('is-visible');
    window.clearTimeout(this.eventTimer);
    this.eventTimer = window.setTimeout(() => this.eventEl.classList.remove('is-visible'), 1500);
  }

  private redraw(): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (this.state !== 'running' || this.video.readyState < 2) return;
    ctx.save();
    if (this.mirror) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    try {
      ctx.drawImage(this.video, 0, 0, w, h);
    } catch {
      /* video can briefly be unavailable while the camera warms up */
    }
    ctx.restore();
    // Soft vignette so the skeleton and badges stay readable.
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(6, 10, 26, 0.28)');
    grad.addColorStop(0.55, 'rgba(6, 10, 26, 0.02)');
    grad.addColorStop(1, 'rgba(6, 10, 26, 0.52)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    const vx = (x: number) => (this.mirror ? 1 - x : x) * w;
    const vy = (y: number) => y * h;
    for (const hand of this.lastHands) {
      const lm = hand.landmarks;
      if (!lm || lm.length < 21) continue;
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = 'rgba(255, 214, 140, 0.72)';
      ctx.beginPath();
      for (const [a, b] of CONNECTIONS) {
        ctx.moveTo(vx(lm[a].x), vy(lm[a].y));
        ctx.lineTo(vx(lm[b].x), vy(lm[b].y));
      }
      ctx.stroke();
      for (let i = 0; i < 21; i++) {
        const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.beginPath();
        ctx.arc(vx(lm[i].x), vy(lm[i].y), tip ? 5 : 3.2, 0, Math.PI * 2);
        ctx.fillStyle = tip ? '#ffe6b0' : 'rgba(125, 211, 252, 0.95)';
        ctx.fill();
      }
      // Aim reticle on the index finger while pointing.
      if (this.lastSnapshot?.pose === 'point') {
        const px = vx(lm[8].x);
        const py = vy(lm[8].y);
        const progress = this.lastSnapshot.pointProgress;
        ctx.beginPath();
        ctx.arc(px, py, 18, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 18, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
        ctx.strokeStyle = '#ffd27d';
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }
    }
  }
}
