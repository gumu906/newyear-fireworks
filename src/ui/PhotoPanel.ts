import type { PhotoManager } from '../media/PhotoManager';
import { icon } from './icons';
import { toast } from './feedback';

const MAX_PHOTOS = 60;

/** Photo library management: multi-import, drag reorder, move, remove, clear. */
export class PhotoPanel {
  readonly element: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLDivElement;
  private readonly empty: HTMLDivElement;
  private readonly countEl: HTMLSpanElement;
  private readonly clearBtn: HTMLButtonElement;
  private dragFrom = -1;
  private items: ReturnType<PhotoManager['items']['slice']> = [];

  constructor(private readonly manager: PhotoManager) {
    this.element = document.createElement('div');
    this.element.className = 'photo-panel';
    this.element.innerHTML = `
      <div class="panel-lead">
        <p>把想给 TA 看的光阴放进来。照片只在本机压缩与展示，不会上传。</p>
        <span class="count-chip"><span data-count>0</span> / ${MAX_PHOTOS}</span>
      </div>
      <div class="dropzone" data-drop tabindex="0" role="button" aria-label="导入照片">
        <span class="dropzone-icon">${icon('image', 26)}</span>
        <strong>点击选择，或把照片拖到这里</strong>
        <small>支持 JPG / PNG / WebP / GIF / BMP / AVIF · 长边自动压到 1600px</small>
      </div>
      <div class="photo-toolbar">
        <button class="btn btn-primary btn-sm" data-add type="button">${icon('upload', 16)} 导入照片</button>
        <button class="btn btn-ghost btn-sm" data-clear type="button">${icon('trash', 15)} 清空</button>
        <span class="toolbar-hint">拖动卡片可调整播放顺序</span>
      </div>
      <div class="photo-empty" data-empty>
        <div class="empty-orb">✦</div>
        <p>相册还是空的</p>
        <small>导入后会以沉浸式画幅出现在烟花中央</small>
      </div>
      <div class="photo-grid" data-list></div>
      <input type="file" accept="image/*" multiple hidden data-input />
    `;
    this.input = this.element.querySelector('[data-input]') as HTMLInputElement;
    this.list = this.element.querySelector('[data-list]') as HTMLDivElement;
    this.empty = this.element.querySelector('[data-empty]') as HTMLDivElement;
    this.countEl = this.element.querySelector('[data-count]') as HTMLSpanElement;
    this.clearBtn = this.element.querySelector('[data-clear]') as HTMLButtonElement;
    const drop = this.element.querySelector('[data-drop]') as HTMLDivElement;
    const addBtn = this.element.querySelector('[data-add]') as HTMLButtonElement;

    addBtn.addEventListener('click', () => this.input.click());
    drop.addEventListener('click', () => this.input.click());
    drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.input.click();
      }
    });
    this.input.addEventListener('change', () => {
      if (this.input.files?.length) void this.importFiles(this.input.files);
      this.input.value = '';
    });
    for (const ev of ['dragenter', 'dragover'] as const) {
      drop.addEventListener(ev, (e) => {
        e.preventDefault();
        drop.classList.add('is-over');
      });
    }
    drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
      const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name));
      if (files.length) void this.importFiles(files);
      else toast('拖入的文件里没有可识别的图片', 'error');
    });
    this.clearBtn.addEventListener('click', () => {
      if (!this.manager.count) return;
      this.manager.clear();
      toast('相册已清空', 'info');
    });
    this.manager.onChange((items) => this.render(items));
    this.render(this.manager.items);
  }

  private async importFiles(files: Iterable<File>): Promise<void> {
    const zone = this.element.querySelector('[data-drop]') as HTMLDivElement;
    zone.classList.add('is-busy');
    const before = this.manager.count;
    try {
      const result = await this.manager.addFiles(files);
      if (result.added.length) {
        toast(`已导入 ${result.added.length} 张照片`, 'success');
      }
      if (result.errors.length) {
        toast(result.errors[0], 'error', 4200);
        if (result.errors.length > 1) console.warn('[photos] import errors', result.errors);
      }
      if (!result.added.length && !result.errors.length && this.manager.count === before) {
        toast('没有可导入的图片', 'error');
      }
    } catch {
      toast('照片导入失败，请重试', 'error');
    } finally {
      zone.classList.remove('is-busy');
    }
  }

  private render(items: typeof this.items): void {
    this.items = items;
    this.countEl.textContent = String(items.length);
    this.empty.style.display = items.length ? 'none' : '';
    this.clearBtn.disabled = items.length === 0;
    this.list.replaceChildren();
    items.forEach((item, index) => {
      const card = document.createElement('div');
      card.className = 'photo-card';
      card.draggable = true;
      card.dataset.index = String(index);
      card.innerHTML = `
        <div class="photo-thumb"><img src="${item.url}" alt="" draggable="false" /><span class="photo-index">${String(index + 1).padStart(2, '0')}</span></div>
        <div class="photo-meta"><span class="photo-name" title="${item.name.replace(/"/g, '&quot;')}"></span><small>${item.width}×${item.height} · ${(item.bytes / 1024).toFixed(0)} KB</small></div>
        <div class="photo-actions">
          <button type="button" class="icon-btn" data-act="up" title="前移" aria-label="前移" ${index === 0 ? 'disabled' : ''}>${icon('up', 15)}</button>
          <button type="button" class="icon-btn" data-act="down" title="后移" aria-label="后移" ${index === items.length - 1 ? 'disabled' : ''}>${icon('down', 15)}</button>
          <button type="button" class="icon-btn danger" data-act="remove" title="移除" aria-label="移除">${icon('trash', 15)}</button>
        </div>
      `;
      (card.querySelector('.photo-name') as HTMLElement).textContent = item.name;
      card.addEventListener('click', (e) => {
        const target = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
        if (!target) return;
        const act = target.dataset.act;
        if (act === 'up') this.manager.move(index, index - 1);
        else if (act === 'down') this.manager.move(index, index + 1);
        else if (act === 'remove') this.manager.remove(item.id);
      });
      card.addEventListener('dragstart', (e) => {
        this.dragFrom = index;
        card.classList.add('is-dragging');
        e.dataTransfer?.setData('text/plain', String(index));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('dragend', () => {
        this.dragFrom = -1;
        card.classList.remove('is-dragging');
        this.list.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
      });
      card.addEventListener('dragover', (e) => {
        if (this.dragFrom < 0) return;
        e.preventDefault();
        card.classList.add('is-drop-target');
      });
      card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('is-drop-target');
        const from = this.dragFrom >= 0 ? this.dragFrom : Number(e.dataTransfer?.getData('text/plain'));
        if (Number.isInteger(from) && from >= 0 && from !== index) this.manager.move(from, index);
      });
      this.list.appendChild(card);
    });
  }
}
