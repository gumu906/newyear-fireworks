import type { MusicEngine } from '../audio/MusicEngine';
import { icon } from './icons';
import { toast } from './feedback';

export interface MusicPanelCallbacks {
  onMusicFiles(files: File[]): Promise<void> | void;
  onLyricFiles(files: File[]): Promise<void> | void;
  onClearLyrics(): void;
  onBellFile(file: File): Promise<void> | void;
  onClearBell(): void;
  onVolumeChange(volume: number): void;
}

function fmtTime(t: number): string {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Music transport, playlist file, LRC import and custom bell controls. */
export class MusicPanel {
  readonly element: HTMLDivElement;
  private readonly trackNameEl: HTMLElement;
  private readonly trackMetaEl: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly demoBtn: HTMLButtonElement;
  private readonly seek: HTMLInputElement;
  private readonly timeCur: HTMLElement;
  private readonly timeDur: HTMLElement;
  private readonly volume: HTMLInputElement;
  private readonly volumeVal: HTMLElement;
  private readonly lyricStatus: HTMLElement;
  private readonly bellStatus: HTMLElement;
  private readonly clearLyricsBtn: HTMLButtonElement;
  private readonly clearBellBtn: HTMLButtonElement;
  private readonly musicInput: HTMLInputElement;
  private readonly lyricInput: HTMLInputElement;
  private readonly bellInput: HTMLInputElement;
  private seeking = false;

  constructor(private readonly music: MusicEngine, private readonly callbacks: MusicPanelCallbacks) {
    this.element = document.createElement('div');
    this.element.className = 'music-panel';
    this.element.innerHTML = `
      <section class="now-playing">
        <div class="album-art" data-album><span>${icon('music', 30)}</span><i></i></div>
        <div class="now-meta">
          <small class="eyebrow">正在播放</small>
          <strong data-track>轻音乐 · 节拍演示</strong>
          <span data-meta>内置 104 BPM 模拟节拍，无需音乐也能开始</span>
        </div>
      </section>
      <div class="transport">
        <button class="round-btn" data-play type="button" aria-label="播放或暂停">${icon('play', 20)}</button>
        <button class="btn btn-ghost btn-sm" data-demo type="button">${icon('rotate', 15)} 从头播放</button>
        <button class="btn btn-primary btn-sm" data-choose-music type="button">${icon('upload', 15)} 选择音乐</button>
      </div>
      <div class="seek-row">
        <span data-cur>0:00</span>
        <input class="slider" type="range" min="0" max="100" step="0.01" value="0" data-seek aria-label="播放进度" />
        <span data-dur>0:00</span>
      </div>
      <div class="field-row volume-row">
        <label>${icon('volume', 17)} 音量</label>
        <input class="slider" type="range" min="0" max="1" step="0.01" value="0.8" data-volume aria-label="音量" />
        <output data-volume-val>80%</output>
      </div>
      <div class="panel-divider"></div>
      <section class="tool-section">
        <div class="section-head">
          <div><h3>${icon('lyrics', 18)} 双语歌词</h3><p class="hint">导入后随音乐显示在画面下方。支持一个双语 LRC（相同时间戳两行），或同时选中原文与译文两个 LRC 文件。</p></div>
          <button class="btn btn-ghost btn-sm" data-lyrics type="button">导入 LRC</button>
        </div>
        <div class="file-status" data-lyric-status>尚未导入歌词</div>
        <button class="link-btn" data-clear-lyrics type="button">清除歌词</button>
      </section>
      <div class="panel-divider"></div>
      <section class="tool-section">
        <div class="section-head">
          <div><h3>${icon('bell', 18)} 自定义钟声</h3><p class="hint">用你们熟悉的声音代替合成钟声。倒计时最后 5 次响铃会使用它。</p></div>
          <button class="btn btn-ghost btn-sm" data-bell type="button">导入钟声</button>
        </div>
        <div class="file-status" data-bell-status>使用内置合成青铜钟声</div>
        <button class="link-btn" data-clear-bell type="button">恢复内置钟声</button>
      </section>
      <div class="panel-divider"></div>
      <section class="tool-section">
        <h3>${icon('sparkles', 18)} 节拍联动</h3>
        <p class="hint">播放音乐时，较重的鼓点会让烟花更密集、图像轻微脉冲；倒计时仪式会自动压低音乐，让钟声成为主角。</p>
        <button class="btn btn-ghost btn-sm" data-test-bell type="button">${icon('bell', 15)} 试听钟声</button>
      </section>
      <input type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac" hidden data-music-input />
      <input type="file" accept=".lrc,.txt,text/plain" multiple hidden data-lyric-input />
      <input type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac" hidden data-bell-input />
    `;
    const q = <T extends HTMLElement>(sel: string) => this.element.querySelector(sel) as T;
    this.trackNameEl = q('[data-track]');
    this.trackMetaEl = q('[data-meta]');
    this.playBtn = q<HTMLButtonElement>('[data-play]');
    this.demoBtn = q<HTMLButtonElement>('[data-demo]');
    this.seek = q<HTMLInputElement>('[data-seek]');
    this.timeCur = q('[data-cur]');
    this.timeDur = q('[data-dur]');
    this.volume = q<HTMLInputElement>('[data-volume]');
    this.volumeVal = q('[data-volume-val]');
    this.lyricStatus = q('[data-lyric-status]');
    this.bellStatus = q('[data-bell-status]');
    this.clearLyricsBtn = q<HTMLButtonElement>('[data-clear-lyrics]');
    this.clearBellBtn = q<HTMLButtonElement>('[data-clear-bell]');
    this.musicInput = q<HTMLInputElement>('[data-music-input]');
    this.lyricInput = q<HTMLInputElement>('[data-lyric-input]');
    this.bellInput = q<HTMLInputElement>('[data-bell-input]');

    this.playBtn.addEventListener('click', async () => {
      try {
        await this.music.toggle();
      } catch {
        toast('音乐播放被浏览器拦截，请再点一次播放', 'error');
      }
      this.update();
    });
    this.demoBtn.addEventListener('click', async () => {
      await this.music.restartFromZero();
      this.update();
    });
    q('[data-choose-music]').addEventListener('click', () => this.musicInput.click());
    this.musicInput.addEventListener('change', async () => {
      const files = Array.from(this.musicInput.files ?? []);
      this.musicInput.value = '';
      if (!files.length) return;
      try {
        await this.callbacks.onMusicFiles(files);
      } catch (err) {
        toast((err as Error)?.message || '音乐加载失败', 'error', 4200);
      }
      this.update();
    });
    this.seek.addEventListener('pointerdown', () => (this.seeking = true));
    this.seek.addEventListener('input', () => {
      this.timeCur.textContent = fmtTime(Number(this.seek.value));
    });
    const commitSeek = () => {
      if (!this.seeking) return;
      this.seeking = false;
      this.music.seek(Number(this.seek.value));
      this.update();
    };
    this.seek.addEventListener('change', commitSeek);
    this.seek.addEventListener('pointerup', commitSeek);
    this.seek.addEventListener('blur', commitSeek);
    this.volume.addEventListener('input', () => {
      this.music.setVolume(Number(this.volume.value));
      this.volumeVal.textContent = `${Math.round(this.music.volume * 100)}%`;
      this.callbacks.onVolumeChange(this.music.volume);
    });
    q('[data-lyrics]').addEventListener('click', () => this.lyricInput.click());
    this.lyricInput.addEventListener('change', async () => {
      const files = Array.from(this.lyricInput.files ?? []);
      this.lyricInput.value = '';
      if (!files.length) return;
      try {
        await this.callbacks.onLyricFiles(files);
      } catch (err) {
        toast((err as Error)?.message || '歌词解析失败', 'error', 4000);
      }
    });
    this.clearLyricsBtn.addEventListener('click', () => this.callbacks.onClearLyrics());
    q('[data-bell]').addEventListener('click', () => this.bellInput.click());
    this.bellInput.addEventListener('change', async () => {
      const file = this.bellInput.files?.[0];
      this.bellInput.value = '';
      if (!file) return;
      try {
        await this.callbacks.onBellFile(file);
      } catch (err) {
        toast((err as Error)?.message || '钟声加载失败', 'error', 4000);
      }
      this.update();
    });
    this.clearBellBtn.addEventListener('click', () => this.callbacks.onClearBell());
    q('[data-test-bell]').addEventListener('click', async () => {
      try {
        await this.music.playBell();
      } catch {
        toast('钟声播放失败', 'error');
      }
    });
    this.volume.value = String(this.music.volume);
    this.volumeVal.textContent = `${Math.round(this.music.volume * 100)}%`;
    this.update();
  }

  /** Volume changed from the settings panel. */
  syncVolume(): void {
    this.volume.value = String(this.music.volume);
    this.volumeVal.textContent = `${Math.round(this.music.volume * 100)}%`;
  }

  setLyricStatus(text: string, hasLyrics: boolean): void {
    this.lyricStatus.textContent = text;
    this.lyricStatus.classList.toggle('is-ready', hasLyrics);
    this.clearLyricsBtn.disabled = !hasLyrics;
  }

  update(): void {
    const playing = this.music.isPlaying;
    this.playBtn.innerHTML = icon(playing ? 'pause' : 'play', 20);
    this.playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
    this.playBtn.classList.toggle('is-playing', playing);
    if (this.music.hasTrack) {
      this.trackNameEl.textContent = this.music.trackName || '未命名音乐';
      this.trackMetaEl.textContent = '本地音乐 · 实时节拍分析';
      this.demoBtn.innerHTML = `${icon('rotate', 15)} 从头播放`;
    } else {
      this.trackNameEl.textContent = this.music.isPlaying ? '轻音乐 · 节拍演示中' : '轻音乐 · 节拍演示';
      this.trackMetaEl.textContent = '内置 104 BPM 模拟节拍，无需音乐也能开始';
      this.demoBtn.innerHTML = `${icon('play', 15)} ${this.music.isPlaying ? '演示中' : '播放演示节拍'}`;
    }
    const dur = this.music.hasTrack ? this.music.duration : 0;
    this.seek.disabled = !this.music.hasTrack;
    this.seek.max = String(Math.max(0.01, dur));
    if (!this.seeking) this.seek.value = String(Math.min(this.music.currentTime, dur));
    this.timeCur.textContent = fmtTime(this.music.hasTrack ? this.music.currentTime : 0);
    this.timeDur.textContent = fmtTime(dur);
    this.bellStatus.textContent = this.music.customBellName ? `自定义钟声：${this.music.customBellName}` : '使用内置合成青铜钟声';
    this.bellStatus.classList.toggle('is-ready', Boolean(this.music.customBellName));
    this.clearBellBtn.disabled = !this.music.customBellName;
    (this.element.querySelector('[data-album]') as HTMLElement)?.classList.toggle('is-spinning', playing);
  }
}
