import type { PhotoItem } from '../media/PhotoManager';
import type { PhotoLayout } from '../media/PhotoStage';
import { isClassicPhotoLook, isIntegratedPhotoLook } from '../media/photoLook';
import type { PhotoLookPreset, PhotoLookState } from '../media/photoLook';
import { icon } from './icons';

export type EditorBackgroundMode = 'checker' | 'scene';

export interface LayoutEditorCallbacks {
  onClose(): void;
  onSelect(index: number): void;
  onLayoutChange(id: string, patch: Partial<PhotoLayout>): void;
  onResetPhoto(id: string): void;
  onResetAll(): void;
  onLookChange(patch: Partial<PhotoLookState>): void;
  onLookPreset(preset: PhotoLookPreset): void;
  onYawChange(degrees: number): void;
  onBackgroundMode(mode: EditorBackgroundMode): void;
}

const LAYOUT_KEYS = ['scale', 'offsetX', 'offsetY', 'rotation'] as const;
const LOOK_KEYS = ['opacity', 'blend', 'warmth'] as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readout(key: string, value: number): string {
  if (key === 'scale') return `×${value.toFixed(2)}`;
  if (key === 'rotation') return `${Math.round((value * 180) / Math.PI)}°`;
  if (key === 'opacity') return `${Math.round(value * 100)}%`;
  if (key === 'yaw') return `${Math.round(value)}°`;
  return `${Math.round(value * 100)}%`;
}

/**
 * Full-screen photo framing editor. It edits presentation metadata only;
 * original image files are never touched.
 */
export class LayoutEditor {
  readonly root: HTMLElement;
  private readonly callbacks: LayoutEditorCallbacks;
  private items: PhotoItem[] = [];
  private selectedIndex = -1;
  private selectedId = '';
  private look: PhotoLookState = { opacity: 1, blend: 0.8, warmth: 0.65 };

  private readonly nameEl: HTMLElement;
  private readonly posEl: HTMLElement;
  private readonly thumbEl: HTMLImageElement;
  private readonly filmEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly touchHintEl: HTMLElement;

  constructor(root: HTMLElement, callbacks: LayoutEditorCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    root.innerHTML = `
      <div class="editor-top">
        <div class="editor-heading">
          <span class="eyebrow">${icon('sliders', 13)} Layout studio</span>
          <h2>照片排版</h2>
          <p class="editor-sub">逐张调整缩放、位置与角度，再让照片融进夜色。</p>
        </div>
        <div class="editor-top-actions">
          <div class="segmented editor-bg-switch" role="group" aria-label="编辑背景预览">
            <button type="button" data-bg="checker">${icon('image', 14)} 高对比编辑底</button>
            <button type="button" data-bg="scene">${icon('sparkles', 14)} 场景预览</button>
          </div>
          <button type="button" class="btn btn-primary" data-done>${icon('check', 15)} 完成排版</button>
        </div>
      </div>

      <div class="editor-layout">
        <aside class="editor-card glass-strong" aria-label="所选照片参数">
          <div class="editor-selected">
            <div class="editor-selected-thumb"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" /></div>
            <div class="editor-selected-meta">
              <span class="editor-kicker">正在调整</span>
              <strong data-name>—</strong>
              <small data-pos>—</small>
            </div>
          </div>

          <div class="editor-sliders">
            <label class="editor-slider">
              <span class="editor-slider-head"><span>缩放</span><output data-out="scale">×1.00</output></span>
              <input type="range" data-key="scale" min="1" max="3" step="0.01" aria-label="照片缩放" />
            </label>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>水平位置</span><output data-out="offsetX">0%</output></span>
              <input type="range" data-key="offsetX" min="-0.6" max="0.6" step="0.005" aria-label="照片水平位置" />
            </label>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>垂直位置</span><output data-out="offsetY">0%</output></span>
              <input type="range" data-key="offsetY" min="-0.6" max="0.6" step="0.005" aria-label="照片垂直位置" />
            </label>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>旋转角度</span><output data-out="rotation">0°</output></span>
              <input type="range" data-key="rotation" min="-180" max="180" step="1" aria-label="照片旋转角度" />
            </label>
          </div>

          <div class="editor-inline-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-reset-photo>${icon('rotate', 13)} 重置这张</button>
            <button type="button" class="btn btn-ghost btn-sm" data-reset-all>恢复全部照片</button>
          </div>

          <div class="editor-divider"></div>

          <div class="editor-global">
            <div class="editor-global-title"><span>整体调整</span><small>统一作用于所有照片</small></div>
            <div class="editor-look-presets" role="group" aria-label="照片融合风格">
              <button type="button" class="editor-look-preset" data-look-preset="integrated" aria-pressed="false">${icon('sparkles', 13)} 夜景融合</button>
              <button type="button" class="editor-look-preset" data-look-preset="classic" aria-pressed="false">${icon('image', 13)} 经典画框</button>
            </div>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>照片整体透明度</span><output data-out="opacity">100%</output></span>
              <input type="range" data-key="opacity" min="0.15" max="1" step="0.01" aria-label="照片整体透明度" />
            </label>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>夜景融合 <small>边缘柔化</small></span><output data-out="blend">80%</output></span>
              <input type="range" data-key="blend" min="0" max="1" step="0.01" aria-label="夜景融合强度" />
            </label>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>暖光染色 <small>烟火氛围</small></span><output data-out="warmth">65%</output></span>
              <input type="range" data-key="warmth" min="0" max="1" step="0.01" aria-label="暖光染色强度" />
            </label>
            <label class="editor-slider">
              <span class="editor-slider-head"><span>场景视角 <small>（场景预览底有效）</small></span><output data-out="yaw">0°</output></span>
              <input type="range" data-key="yaw" min="-45" max="45" step="1" aria-label="编辑器的场景视角" />
            </label>
          </div>

          <p class="editor-note">${icon('info', 13)} 调整只改变展示效果，不会覆盖原始照片。融合与暖光适合夜景；想保留清晰圆角画框可切换“经典画框”。</p>
          <p class="editor-touch" data-touch-hint hidden>提示：竖屏或键盘 ← → 也能切换照片。</p>
        </aside>
      </div>

      <aside class="editor-film glass-strong" aria-label="照片列表">
        <div class="editor-film-head"><span>选一张照片</span><small data-count>0 张</small></div>
        <div class="editor-film-list" data-film></div>
      </aside>
    `;

    this.nameEl = root.querySelector<HTMLElement>('[data-name]')!;
    this.posEl = root.querySelector<HTMLElement>('[data-pos]')!;
    this.thumbEl = root.querySelector<HTMLImageElement>('.editor-selected-thumb img')!;
    this.filmEl = root.querySelector<HTMLElement>('[data-film]')!;
    this.countEl = root.querySelector<HTMLElement>('[data-count]')!;
    this.touchHintEl = root.querySelector<HTMLElement>('[data-touch-hint]')!;

    root.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('[data-done]')) {
        this.callbacks.onClose();
        return;
      }
      const bgBtn = target.closest<HTMLButtonElement>('[data-bg]');
      if (bgBtn) {
        const mode = bgBtn.dataset.bg as EditorBackgroundMode;
        this.callbacks.onBackgroundMode(mode);
        return;
      }
      if (target.closest('[data-reset-photo]')) {
        if (this.selectedId) this.callbacks.onResetPhoto(this.selectedId);
        return;
      }
      if (target.closest('[data-reset-all]')) {
        this.callbacks.onResetAll();
        return;
      }
      const presetBtn = target.closest<HTMLButtonElement>('[data-look-preset]');
      if (presetBtn) {
        const preset = presetBtn.dataset.lookPreset;
        if (preset === 'integrated' || preset === 'classic') this.callbacks.onLookPreset(preset);
        return;
      }
      const film = target.closest<HTMLElement>('[data-film-index]');
      if (film) {
        const index = Number(film.dataset.filmIndex);
        if (Number.isInteger(index)) this.callbacks.onSelect(index);
      }
    });

    root.addEventListener('input', (event) => {
      const input = event.target as HTMLInputElement;
      const key = input.dataset.key;
      if (!key) return;
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      const out = root.querySelector<HTMLOutputElement>(`[data-out="${key}"]`);
      if (key === 'opacity' || key === 'blend' || key === 'warmth') {
        if (out) out.textContent = readout(key, value);
        this.look = { ...this.look, [key]: value };
        this.syncPresetState();
        this.callbacks.onLookChange({ [key]: value });
        return;
      }
      if (key === 'yaw') {
        if (out) out.textContent = readout(key, value);
        this.callbacks.onYawChange(value);
        return;
      }
      if (!this.selectedId) return;
      if (out) out.textContent = readout(key, value);
      if (key === 'rotation') {
        this.callbacks.onLayoutChange(this.selectedId, { rotation: (value * Math.PI) / 180 });
      } else {
        this.callbacks.onLayoutChange(this.selectedId, { [key]: value });
      }
    });
  }

  get isOpen(): boolean {
    return this.root.classList.contains('is-open');
  }

  open(
    items: PhotoItem[],
    selectedIndex: number,
    layout: PhotoLayout,
    look: PhotoLookState,
    yawDegrees: number,
    background: EditorBackgroundMode,
  ): void {
    this.items = items;
    this.root.classList.remove('hidden');
    this.root.classList.add('is-open');
    this.root.setAttribute('aria-hidden', 'false');
    this.setSelection(items, selectedIndex, layout, look, yawDegrees);
    this.setBackgroundMode(background);
  }

  close(): void {
    this.root.classList.remove('is-open');
    this.root.classList.add('hidden');
    this.root.setAttribute('aria-hidden', 'true');
  }

  /** Refresh the selected item and every bound control. */
  setSelection(
    items: PhotoItem[],
    selectedIndex: number,
    layout: PhotoLayout,
    look: PhotoLookState,
    yawDegrees: number,
  ): void {
    this.items = items;
    this.selectedIndex = selectedIndex;
    const item = items[selectedIndex];
    this.selectedId = item?.id ?? '';
    this.sync(layout, look, yawDegrees);
    this.renderFilm();
    this.renderSelected();
    this.touchHintEl.hidden = items.length <= 1;
  }

  /** Update slider positions/outputs without rebuilding the filmstrip. */
  sync(layout: PhotoLayout, look: PhotoLookState, yawDegrees: number): void {
    this.look = { ...look };
    const values: Record<string, number> = {
      scale: layout.scale,
      offsetX: layout.offsetX,
      offsetY: layout.offsetY,
      rotation: (layout.rotation * 180) / Math.PI,
      opacity: look.opacity,
      blend: look.blend,
      warmth: look.warmth,
      yaw: yawDegrees,
    };
    for (const key of [...LAYOUT_KEYS, ...LOOK_KEYS, 'yaw'] as const) {
      const input = this.root.querySelector<HTMLInputElement>(`[data-key="${key}"]`);
      const out = this.root.querySelector<HTMLOutputElement>(`[data-out="${key}"]`);
      if (input) input.value = String(values[key]);
      if (out) out.textContent = readout(key, values[key]);
    }
    this.syncPresetState();
  }

  private syncPresetState(): void {
    const active: PhotoLookPreset | null = isClassicPhotoLook(this.look)
      ? 'classic'
      : isIntegratedPhotoLook(this.look)
        ? 'integrated'
        : null;
    this.root.querySelectorAll<HTMLButtonElement>('[data-look-preset]').forEach((button) => {
      const on = button.dataset.lookPreset === active;
      button.classList.toggle('is-active', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  setBackgroundMode(mode: EditorBackgroundMode): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-bg]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.bg === mode);
    });
  }

  private renderSelected(): void {
    const item = this.items[this.selectedIndex];
    if (!item) {
      this.nameEl.textContent = '—';
      this.posEl.textContent = '—';
      this.thumbEl.removeAttribute('src');
      return;
    }
    this.nameEl.textContent = item.name;
    this.posEl.textContent = `第 ${this.selectedIndex + 1} 张 / 共 ${this.items.length} 张 · ${item.width} × ${item.height}`;
    this.thumbEl.src = item.url;
    this.thumbEl.alt = item.name;
  }

  private renderFilm(): void {
    this.countEl.textContent = `${this.items.length} 张`;
    this.filmEl.innerHTML = this.items
      .map(
        (item, index) => `
        <button type="button" class="editor-film-item${index === this.selectedIndex ? ' is-active' : ''}" data-film-index="${index}">
          <span class="editor-film-num">${String(index + 1).padStart(2, '0')}</span>
          <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.name)}" draggable="false" />
          <span class="editor-film-name">${escapeHtml(item.name)}</span>
        </button>`,
      )
      .join('');
    const active = this.filmEl.querySelector<HTMLElement>('.is-active');
    // Scroll only the filmstrip itself. Native scrollIntoView also scrolls
    // overflow:hidden ancestors (here #app), which used to shift the entire
    // editor layer and canvas off-screen when a film item was focused.
    if (active) {
      const listRect = this.filmEl.getBoundingClientRect();
      const itemRect = active.getBoundingClientRect();
      if (itemRect.top < listRect.top) {
        this.filmEl.scrollTop += itemRect.top - listRect.top - 4;
      } else if (itemRect.bottom > listRect.bottom) {
        this.filmEl.scrollTop += itemRect.bottom - listRect.bottom + 4;
      }
      if (itemRect.left < listRect.left) {
        this.filmEl.scrollLeft += itemRect.left - listRect.left - 4;
      } else if (itemRect.right > listRect.right) {
        this.filmEl.scrollLeft += itemRect.right - listRect.right + 4;
      }
    }
  }
}
