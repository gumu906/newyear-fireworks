import type { LrcLine } from './LrcParser';
import { findActiveLineIndex } from './LrcParser';

/**
 * Bottom-centre bilingual lyric strip: current original line above its
 * translation, with a soft rise-in animation whenever the line changes.
 */
export class LyricsView {
  readonly root: HTMLDivElement;
  private readonly originalEl: HTMLDivElement;
  private readonly translationEl: HTMLDivElement;
  private lines: LrcLine[] = [];
  private activeIndex = -2;
  private shown = false;
  private enabled = false;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'lyrics-layer';
    this.root.setAttribute('aria-live', 'off');
    this.originalEl = document.createElement('div');
    this.originalEl.className = 'lyric-original';
    this.translationEl = document.createElement('div');
    this.translationEl.className = 'lyric-translation';
    this.root.append(this.originalEl, this.translationEl);
    parent.appendChild(this.root);
  }

  setLines(lines: LrcLine[]): void {
    this.lines = lines;
    this.activeIndex = -2;
    this.enabled = lines.length > 0;
    if (!this.enabled) this.hide();
  }

  clear(): void {
    this.lines = [];
    this.enabled = false;
    this.activeIndex = -2;
    this.hide();
  }

  private hide(): void {
    this.shown = false;
    this.root.classList.remove('is-visible');
  }

  private show(): void {
    if (this.shown) return;
    this.shown = true;
    this.root.classList.add('is-visible');
  }

  update(timeSec: number, allowed: boolean): void {
    if (!this.enabled || !allowed) {
      this.hide();
      return;
    }
    const idx = findActiveLineIndex(this.lines, timeSec);
    if (idx < 0) {
      this.hide();
      return;
    }
    if (idx !== this.activeIndex) {
      this.activeIndex = idx;
      const line = this.lines[idx];
      this.originalEl.textContent = line.text;
      this.translationEl.textContent = line.translation ?? '';
      this.root.classList.toggle('has-translation', Boolean(line.translation));
      this.root.classList.remove('lyric-swap');
      // Restart the CSS entrance animation for the new line.
      void this.root.offsetWidth;
      this.root.classList.add('lyric-swap');
    }
    this.show();
  }
}
