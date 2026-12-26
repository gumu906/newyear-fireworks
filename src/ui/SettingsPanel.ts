import type { Settings } from '../core/settings';
import { DEFAULT_SETTINGS, normalizeSettings } from '../core/settings';
import {
  normalizeFlightQuality,
  normalizeFrameCap,
} from '../flight/flightConfig';
import type { FlightFrameCap, FlightQuality } from '../flight/flightConfig';
import { icon } from './icons';

type FieldKind = 'range' | 'toggle' | 'select' | 'text' | 'number';

interface FieldDef {
  key: keyof Settings;
  label: string;
  hint?: string;
  kind: FieldKind;
  group: string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: Array<{ value: string; label: string }>;
}

const FIELDS: FieldDef[] = [
  { key: 'startYear', label: '起始年份', kind: 'text', group: '跨年仪式' },
  { key: 'targetYear', label: '目标年份', hint: '片头粒子聚成目标年份与新年祝福语；终章再让起始年份变形为目标年份。', kind: 'text', group: '跨年仪式' },
  {
    key: 'triggerMode', label: '开始方式', kind: 'select', group: '跨年仪式',
    options: [{ value: 'ritual', label: '立即开始完整仪式' }, { value: 'countdown', label: '对齐真实跨年倒计时（最后 10 秒入场）' }],
    hint: '倒计时模式以目标年份 1 月 1 日 00:00（本机时区）为终点，最后 10 秒自动开演。',
  },
  { key: 'middleDuration', label: '烟花相册时长', kind: 'range', group: '跨年仪式', min: 10, max: 600, step: 5, unit: '秒' },
  { key: 'alignWithMusic', label: '相册时长对齐整首音乐', kind: 'toggle', group: '跨年仪式', hint: '开启并载入音乐后，中段时长会自动改为音乐剩余时长。' },
  { key: 'density', label: '烟花密度', kind: 'range', group: '烟花与镜头', min: 0.4, max: 1.6, step: 0.05, unit: '×' },
  { key: 'autoRotate', label: '镜头缓慢自动旋转', kind: 'toggle', group: '烟花与镜头' },
  { key: 'viewSpeed', label: '视角灵敏度', kind: 'range', group: '烟花与镜头', min: 0.3, max: 2, step: 0.05, unit: '×' },
  { key: 'gestureSensitivity', label: '手势灵敏度', kind: 'range', group: '手势交互', min: 0.5, max: 2, step: 0.05, unit: '×' },
  { key: 'mirrorCamera', label: '镜像手势坐标（自拍视角）', kind: 'toggle', group: '手势交互', hint: '开启后，你向右移动手掌，画面中的手也向右。' },
  { key: 'beatSync', label: '鼓点驱动特效', kind: 'toggle', group: '节拍与照片' },
  { key: 'beatSensitivity', label: '节拍灵敏度', kind: 'range', group: '节拍与照片', min: 0.5, max: 2, step: 0.05, unit: '×' },
  { key: 'photoInterval', label: '中段换片间隔', kind: 'range', group: '节拍与照片', min: 1.5, max: 10, step: 0.1, unit: '秒' },
  { key: 'idlePhotoInterval', label: '自由模式换片间隔', kind: 'range', group: '节拍与照片', min: 2, max: 12, step: 0.1, unit: '秒' },
  {
    key: 'transition', label: '照片切换效果', kind: 'select', group: '节拍与照片',
    options: [{ value: 'random', label: '随机混合' }, { value: 'fade', label: '柔光淡入淡出' }, { value: 'zoom', label: '呼吸推近' }, { value: 'dissolve', label: '金粉溶解' }],
  },
  { key: 'volume', label: '音量', kind: 'range', group: '声音', min: 0, max: 1, step: 0.01, unit: '%' },
];

export interface SettingsPanelPerformance {
  quality: FlightQuality;
  frameCap: FlightFrameCap;
  onQualityChange: (quality: FlightQuality) => void;
  onFrameCapChange: (frameCap: FlightFrameCap) => void;
}

/** All tunable settings as a native form; every change is emitted live. */
export class SettingsPanel {
  readonly element: HTMLDivElement;
  private readonly controls = new Map<keyof Settings, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
  private readonly outputs = new Map<keyof Settings, HTMLOutputElement>();
  private qualitySelect!: HTMLSelectElement;
  private frameCapSelect!: HTMLSelectElement;
  private perfStatusEl!: HTMLElement;
  private perfStatusText!: HTMLElement;
  private lastPerfStatus = '';

  constructor(
    initial: Settings,
    private readonly onChange: (patch: Partial<Settings>) => void,
    private readonly performance?: SettingsPanelPerformance,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'settings-panel';
    if (this.performance) this.buildPerformanceSection();
    let currentGroup = '';
    let groupEl: HTMLElement | null = null;
    for (const def of FIELDS) {
      if (def.group !== currentGroup) {
        currentGroup = def.group;
        const section = document.createElement('section');
        section.className = 'settings-group';
        section.innerHTML = `<h3>${def.group}</h3>`;
        groupEl = document.createElement('div');
        groupEl.className = 'settings-group-body';
        section.appendChild(groupEl);
        this.element.appendChild(section);
      }
      groupEl!.appendChild(this.buildField(def));
    }
    const footer = document.createElement('div');
    footer.className = 'settings-footer';
    footer.innerHTML = `<button class="btn btn-ghost btn-sm" type="button" data-reset>${icon('rotate', 15)} 恢复默认设置</button><p class="hint">设置会自动保存在本机浏览器。年份、目标时间与音量在下次打开时恢复。</p>`;
    footer.querySelector('[data-reset]')?.addEventListener('click', () => {
      const patch: Partial<Settings> = { ...DEFAULT_SETTINGS };
      // Media-related names are runtime state and stay under the music panel.
      delete (patch as Record<string, unknown>).lrcName;
      delete (patch as Record<string, unknown>).bellName;
      this.onChange(patch);
      this.sync(normalizeSettings({ ...DEFAULT_SETTINGS }));
      if (this.performance) {
        this.performance.onQualityChange('auto');
        this.performance.onFrameCapChange('auto');
        this.syncPerformanceControls('auto', 'auto');
      }
    });
    this.element.appendChild(footer);
    this.sync(initial);
  }

  /** Rebuild-free live readout; cheap to call from the render loop. */
  setPerformanceStatus(level: 'low' | 'medium' | 'high', fps: number, setting: FlightQuality): void {
    if (!this.performance) return;
    const label = level === 'high' ? '高画质' : level === 'medium' ? '均衡' : '流畅优先';
    const mode = setting === 'auto' ? '自动' : '已锁定';
    const fpsText = Number.isFinite(fps) && fps > 0 ? `约 ${Math.round(fps)} FPS` : '等待首帧';
    const text = `${fpsText} · 当前「${label}」· ${mode}`;
    if (text === this.lastPerfStatus) return;
    this.lastPerfStatus = text;
    this.perfStatusText.textContent = text;
    this.perfStatusEl.dataset.level = level;
  }

  syncPerformanceControls(quality: FlightQuality, frameCap: FlightFrameCap): void {
    if (!this.performance) return;
    this.qualitySelect.value = quality;
    this.frameCapSelect.value = String(frameCap);
  }

  private buildPerformanceSection(): void {
    const perf = this.performance!;
    const section = document.createElement('section');
    section.className = 'settings-group settings-group-perf';
    const title = document.createElement('h3');
    title.textContent = '性能与画质';
    section.appendChild(title);
    const body = document.createElement('div');
    body.className = 'settings-group-body';

    const addSelectRow = (
      id: string,
      labelText: string,
      hintText: string,
      options: Array<{ value: string; label: string }>,
    ): HTMLSelectElement => {
      const row = document.createElement('div');
      row.className = 'field-row field-select';
      const label = document.createElement('label');
      label.htmlFor = id;
      label.textContent = labelText;
      const stack = document.createElement('div');
      stack.className = 'field-stack';
      const select = document.createElement('select');
      select.id = id;
      select.className = 'select';
      for (const opt of options) {
        const option = document.createElement('option');
        option.value = opt.value;
        option.textContent = opt.label;
        select.appendChild(option);
      }
      stack.appendChild(select);
      const hint = document.createElement('p');
      hint.className = 'hint field-hint';
      hint.textContent = hintText;
      row.append(label, stack, hint);
      body.appendChild(row);
      return select;
    };

    this.qualitySelect = addSelectRow(
      'set-perf-quality',
      '画质档位',
      '先选「自动」。仍觉得卡可选「流畅优先」；想让画面更细腻可选「高画质」。',
      [
        { value: 'auto', label: '自动（推荐）' },
        { value: 'high', label: '高画质 · 满配光影' },
        { value: 'medium', label: '均衡 · 保留大片质感' },
        { value: 'low', label: '流畅优先 · 适合核显 / 高分屏' },
      ],
    );
    this.qualitySelect.addEventListener('change', () => {
      this.performance?.onQualityChange(normalizeFlightQuality(this.qualitySelect.value));
    });

    this.frameCapSelect = addSelectRow(
      'set-perf-frame-cap',
      '帧率上限',
      '限制上限可降低发热与耗电。跟随显示器最顺滑；遇到卡顿可先选 60 FPS。',
      [
        { value: 'auto', label: '跟随显示器' },
        { value: '30', label: '30 FPS · 省电降温' },
        { value: '60', label: '60 FPS · 标准顺滑' },
        { value: '90', label: '90 FPS · 高刷' },
        { value: '120', label: '120 FPS · 电竞屏' },
        { value: '144', label: '144 FPS · 旗舰高刷' },
      ],
    );
    this.frameCapSelect.addEventListener('change', () => {
      const raw = this.frameCapSelect.value;
      this.performance?.onFrameCapChange(normalizeFrameCap(raw === 'auto' ? raw : Number(raw)));
    });

    const status = document.createElement('div');
    status.className = 'perf-status';
    status.dataset.level = 'high';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const dot = document.createElement('span');
    dot.className = 'perf-dot';
    const statusText = document.createElement('span');
    statusText.className = 'perf-status-text';
    status.append(dot, statusText);
    body.appendChild(status);
    const tip = document.createElement('p');
    tip.className = 'hint perf-tip';
    tip.textContent = '想让笔记本更顺：在 Windows「设置 → 系统 → 屏幕 → 显示卡」中把浏览器设为「高性能」，让它使用独立显卡；插电并开启高性能电源模式。';
    body.appendChild(tip);

    this.perfStatusEl = status;
    this.perfStatusText = statusText;
    section.appendChild(body);
    this.element.appendChild(section);
    this.syncPerformanceControls(perf.quality, perf.frameCap);
    this.setPerformanceStatus('high', 0, perf.quality);
  }

  private buildField(def: FieldDef): HTMLElement {
    const row = document.createElement('div');
    row.className = `field-row field-${def.kind}`;
    const id = `set-${def.key}`;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = def.label;

    if (def.kind === 'toggle') {
      const switchWrap = document.createElement('span');
      switchWrap.className = 'switch';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = id;
      switchWrap.appendChild(input);
      switchWrap.insertAdjacentHTML('beforeend', '<span class="switch-track"></span>');
      row.append(label, switchWrap);
      input.addEventListener('change', () => this.onChange({ [def.key]: input.checked } as Partial<Settings>));
      this.controls.set(def.key, input);
    } else if (def.kind === 'select') {
      const select = document.createElement('select');
      select.id = id;
      select.className = 'select';
      for (const opt of def.options ?? []) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        select.appendChild(o);
      }
      select.addEventListener('change', () => this.onChange({ [def.key]: select.value } as Partial<Settings>));
      const stack = document.createElement('div');
      stack.className = 'field-stack';
      stack.append(select);
      row.append(label, stack);
      this.controls.set(def.key, select);
    } else if (def.kind === 'range') {
      const wrap = document.createElement('div');
      wrap.className = 'range-wrap';
      const input = document.createElement('input');
      input.type = 'range';
      input.id = id;
      input.className = 'slider';
      input.min = String(def.min ?? 0);
      input.max = String(def.max ?? 1);
      input.step = String(def.step ?? 0.01);
      const out = document.createElement('output');
      wrap.append(input, out);
      row.append(label, wrap);
      input.addEventListener('input', () => {
        const raw = Number(input.value);
        this.onChange({ [def.key]: raw } as Partial<Settings>);
      });
      this.controls.set(def.key, input);
      this.outputs.set(def.key, out);
    } else {
      const input = document.createElement('input');
      input.type = def.kind === 'number' ? 'number' : 'text';
      input.id = id;
      input.className = 'text-input';
      if (def.min !== undefined) input.min = String(def.min);
      if (def.max !== undefined) input.max = String(def.max);
      if (def.kind === 'text') input.maxLength = 8;
      input.autocomplete = 'off';
      input.addEventListener('change', () => {
        const value = def.kind === 'number' ? Number(input.value) : input.value;
        this.onChange({ [def.key]: value } as Partial<Settings>);
      });
      row.append(label, input);
      this.controls.set(def.key, input);
    }
    if (def.hint) {
      const hint = document.createElement('p');
      hint.className = 'hint field-hint';
      hint.textContent = def.hint;
      row.appendChild(hint);
    }
    return row;
  }

  sync(settings: Settings): void {
    for (const def of FIELDS) {
      const control = this.controls.get(def.key);
      if (!control) continue;
      const value = settings[def.key];
      if (def.kind === 'toggle') (control as HTMLInputElement).checked = Boolean(value);
      else (control as HTMLInputElement).value = String(value);
      const out = this.outputs.get(def.key);
      if (out) {
        out.textContent = def.key === 'volume'
          ? `${Math.round(Number(value) * 100)}%`
          : def.key === 'density' || def.key === 'viewSpeed' || def.key === 'gestureSensitivity' || def.key === 'beatSensitivity'
            ? `${Number(value).toFixed(2)}${def.unit ?? ''}`
            : `${value}${def.unit ?? ''}`;
      }
    }
  }
}
