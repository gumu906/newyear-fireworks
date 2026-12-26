import type { HandInput, Landmark } from './GestureRecognizer';

export type TrackerState = 'idle' | 'loading' | 'running' | 'denied' | 'notfound' | 'busy' | 'error' | 'unsupported';

export interface TrackerErrorInfo {
  state: TrackerState;
  message: string;
}

interface TrackerCallbacks {
  onFrame: (hands: HandInput[], nowMs: number) => void;
  onState: (state: TrackerState, message: string) => void;
}

/**
 * Webcam + MediaPipe Hand Landmarker wrapper. Model and WASM are served from
 * the project's own /mediapipe directory so no runtime CDN is required.
 * The stream is consumed only locally by the landmarker; it is never recorded.
 */
export class HandTracker {
  state: TrackerState = 'idle';
  private landmarker: any = null;
  private stream: MediaStream | null = null;
  private running = false;
  private rafId = 0;
  private lastVideoTime = -1;
  private errorStreak = 0;
  private startSeq = 0;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly callbacks: TrackerCallbacks,
  ) {}

  private setState(state: TrackerState, message: string): void {
    this.state = state;
    this.callbacks.onState(state, message);
  }

  async start(): Promise<void> {
    if (this.running || this.state === 'loading') return;
    const seq = ++this.startSeq;
    this.setState('loading', '正在请求摄像头…');
    if (!navigator.mediaDevices?.getUserMedia) {
      this.setState('unsupported', '当前浏览器不支持摄像头访问');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          aspectRatio: { ideal: 4 / 3 },
        },
      });
    } catch (err) {
      if (seq !== this.startSeq) return;
      const name = (err as { name?: string })?.name ?? '';
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        this.setState('denied', '摄像头未授权，已切换鼠标 / 触控模式');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
        this.setState('notfound', '未检测到摄像头，已切换鼠标 / 触控模式');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        this.setState('busy', '摄像头被占用，已切换鼠标 / 触控模式');
      } else {
        this.setState('error', '摄像头启动失败，已切换鼠标 / 触控模式');
      }
      return;
    }
    if (seq !== this.startSeq) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    try {
      this.video.srcObject = stream;
      this.video.muted = true;
      this.video.playsInline = true;
      await this.video.play();
    } catch {
      /* autoplay of a muted stream can still reject on rare platforms; detection needs readyState */
    }
    if (seq !== this.startSeq) {
      this.stopStream();
      return;
    }

    this.setState('loading', '正在加载手势模型…');
    try {
      const vision = await import('@mediapipe/tasks-vision');
      const base = new URL('.', document.baseURI).href;
      const wasmDir = new URL('mediapipe/wasm', base).href;
      const modelPath = new URL('mediapipe/hand_landmarker.task', base).href;
      const fileset = await vision.FilesetResolver.forVisionTasks(wasmDir);
      const makeOptions = (delegate: 'GPU' | 'CPU') => ({
        baseOptions: { modelAssetPath: modelPath, delegate },
        runningMode: 'VIDEO' as const,
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      try {
        this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, makeOptions('GPU'));
      } catch {
        this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, makeOptions('CPU'));
      }
    } catch (err) {
      if (seq !== this.startSeq) {
        try {
          this.landmarker?.close?.();
        } catch {
          /* ignore */
        }
        this.landmarker = null;
        this.stopStream();
        return;
      }
      this.stopStream();
      this.setState('error', '手势模型加载失败，已切换鼠标 / 触控模式');
      return;
    }
    if (seq !== this.startSeq) {
      try {
        this.landmarker?.close?.();
      } catch {
        /* ignore */
      }
      this.landmarker = null;
      this.stopStream();
      return;
    }
    this.running = true;
    this.lastVideoTime = -1;
    this.errorStreak = 0;
    this.setState('running', '手势识别已就绪');
    this.loop();
  }

  private loop = (): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);
    if (document.hidden) return;
    const video = this.video;
    if (video.readyState < 2 || !this.landmarker) return;
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;
    try {
      const result = this.landmarker.detectForVideo(video, performance.now());
      const hands: HandInput[] = [];
      const lm = result?.landmarks ?? [];
      for (let i = 0; i < lm.length; i++) {
        const cat = result?.handedness?.[i]?.[0] ?? result?.handednesses?.[i]?.[0];
        hands.push({
          landmarks: lm[i] as Landmark[],
          handedness: cat?.categoryName,
          score: cat?.score,
        });
      }
      this.errorStreak = 0;
      this.callbacks.onFrame(hands, performance.now());
    } catch {
      this.errorStreak++;
      if (this.errorStreak >= 8) {
        this.running = false;
        cancelAnimationFrame(this.rafId);
        this.stopStream();
        this.setState('error', '手势识别中断，已切换鼠标 / 触控模式');
      }
    }
  };

  private stopStream(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    try {
      this.video.srcObject = null;
    } catch {}
  }

  stop(): void {
    this.startSeq++;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    try {
      this.landmarker?.close?.();
    } catch {}
    this.landmarker = null;
    this.stopStream();
    this.setState('idle', '摄像头已关闭');
  }
}
