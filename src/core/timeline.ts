import { clamp, smoothstep } from './math';

export const TIMELINE = {
  INTRO_CONVERGE: 3.0,
  INTRO_HOLD: 2.0,
  INTRO_SCATTER: 1.3,
  INTRO_TOTAL: 6.3,
  FINALE_DUCK: 2.2,
  BELL_INTERVAL: 1.8,
  BELL_COUNT: 5,
  BELL_FINAL_OFFSET: 7.2,
  GATHER_DURATION: 2.3,
  MORPH_START: 3.15,
  MORPH_DURATION: 4.05,
  /** Full midnight-to-afterglow choreography (15 instant blooms + 36 shells). */
  CELEBRATE_HOLD: 6.0,
  FINALE_SCATTER: 1.4,
  /** Time from the start of the dim-out until the final bell / new year instant. */
  FINALE_FROM_DUCK_TO_FINAL_BELL: 2.2 + 7.2,
  FINALE_TOTAL: 2.2 + 7.2 + 6.0 + 1.4,
  COUNTDOWN_VISIBLE_SECONDS: 10,
} as const;

export type TimelineMode = 'free' | 'intro' | 'middle' | 'finale';
export type TimelinePhase =
  | 'free'
  | 'intro-converge'
  | 'intro-hold'
  | 'intro-scatter'
  | 'middle'
  | 'finale-duck'
  | 'finale-bells'
  | 'finale-celebrate'
  | 'finale-scatter';

export type TimelineEventType =
  | 'intro-scatter'
  | 'middle-start'
  | 'bell'
  | 'morph-start'
  | 'new-year'
  | 'finale-scatter'
  | 'show-end';

export interface TimelineEvent {
  type: TimelineEventType;
  bellIndex?: number;
}

export interface TimelineSnapshot {
  mode: TimelineMode;
  phase: TimelinePhase;
  elapsed: number;
  middleDuration: number;
  bellIndex: number;
  gatherProgress: number;
  morphProgress: number;
  scatterProgress: number;
  celebrateProgress: number;
  /** 0 = full brightness, 1 = fully dimmed for the bell ritual. */
  dim: number;
  active: boolean;
  inMiddle: boolean;
  inFreeShow: boolean;
}

/**
 * Deterministic show clock. All visual modules react to the events and snapshot
 * values emitted here, which keeps the ceremony in sync even after frame drops.
 */
export class NewYearTimeline {
  mode: TimelineMode = 'free';
  modeTime = 0;
  middleDuration: number;
  finaleTime = 0;
  bellIndex = -1;

  constructor(middleDuration = 60) {
    this.middleDuration = Math.max(0.1, middleDuration);
  }

  get active(): boolean {
    return this.mode !== 'free';
  }

  reset(): void {
    this.mode = 'free';
    this.modeTime = 0;
    this.finaleTime = 0;
    this.bellIndex = -1;
  }

  startIntro(middleDuration: number): void {
    this.middleDuration = Math.max(0.1, middleDuration);
    this.mode = 'intro';
    this.modeTime = 0;
    this.finaleTime = 0;
    this.bellIndex = -1;
  }

  startFinale(): void {
    this.mode = 'finale';
    this.modeTime = 0;
    this.finaleTime = 0;
    this.bellIndex = -1;
  }

  update(dt: number): TimelineEvent[] {
    const events: TimelineEvent[] = [];
    if (dt <= 0 || this.mode === 'free') return events;

    if (this.mode === 'intro') {
      const prev = this.modeTime;
      const next = prev + dt;
      const scatterStart = TIMELINE.INTRO_CONVERGE + TIMELINE.INTRO_HOLD;
      if (prev < scatterStart && next >= scatterStart) {
        events.push({ type: 'intro-scatter' });
      }
      if (prev < TIMELINE.INTRO_TOTAL && next >= TIMELINE.INTRO_TOTAL) {
        events.push({ type: 'middle-start' });
        this.mode = 'middle';
        this.modeTime = next - TIMELINE.INTRO_TOTAL;
      } else {
        this.modeTime = next;
      }
      return events;
    }

    if (this.mode === 'middle') {
      const prev = this.modeTime;
      const next = prev + dt;
      if (prev < this.middleDuration && next >= this.middleDuration) {
        this.startFinale();
        events.push({ type: 'bell', bellIndex: -1 } as any); // replaced below
        events.pop();
        // The first update of the finale will emit the duck → bell transitions.
        const remain = next - this.middleDuration;
        if (remain > 0) events.push(...this.update(remain));
      } else {
        this.modeTime = next;
      }
      return events;
    }

    // finale
    const prev = this.finaleTime;
    const next = prev + dt;
    const bellStart = TIMELINE.FINALE_DUCK;
    const bellEnd = TIMELINE.FINALE_DUCK + TIMELINE.BELL_FINAL_OFFSET;
    const morphAt = bellStart + TIMELINE.MORPH_START;
    const scatterAt = bellEnd + TIMELINE.CELEBRATE_HOLD;
    const endAt = TIMELINE.FINALE_TOTAL;

    if (prev < bellEnd) {
      for (let i = 0; i < TIMELINE.BELL_COUNT; i++) {
        const at = bellStart + i * TIMELINE.BELL_INTERVAL;
        if (prev < at && next >= at) {
          events.push({ type: 'bell', bellIndex: i });
          this.bellIndex = i;
        } else if (i === TIMELINE.BELL_COUNT - 1 && prev < endAt && next >= bellEnd) {
          // handled by the loop condition above (last bell sits exactly on bellEnd)
        }
      }
    }
    if (prev < morphAt && next >= morphAt) events.push({ type: 'morph-start' });
    if (prev < bellEnd && next >= bellEnd) events.push({ type: 'new-year' });
    if (prev < scatterAt && next >= scatterAt) events.push({ type: 'finale-scatter' });
    if (prev < endAt && next >= endAt) {
      events.push({ type: 'show-end' });
      this.mode = 'free';
      this.modeTime = next - endAt;
      this.finaleTime = 0;
    } else {
      this.finaleTime = next;
    }
    return events;
  }

  getSnapshot(): TimelineSnapshot {
    const base: TimelineSnapshot = {
      mode: this.mode,
      phase: 'free',
      elapsed: this.modeTime,
      middleDuration: this.middleDuration,
      bellIndex: this.bellIndex,
      gatherProgress: 0,
      morphProgress: 0,
      scatterProgress: 0,
      celebrateProgress: 0,
      dim: 0,
      active: this.mode !== 'free',
      inMiddle: this.mode === 'middle',
      inFreeShow: this.mode === 'free',
    };
    if (this.mode === 'intro') {
      const t = this.modeTime;
      const scatterStart = TIMELINE.INTRO_CONVERGE + TIMELINE.INTRO_HOLD;
      base.elapsed = t;
      if (t < TIMELINE.INTRO_CONVERGE) {
        base.phase = 'intro-converge';
        base.gatherProgress = clamp(t / TIMELINE.INTRO_CONVERGE, 0, 1);
      } else if (t < scatterStart) {
        base.phase = 'intro-hold';
        base.gatherProgress = 1;
      } else {
        base.phase = 'intro-scatter';
        base.gatherProgress = 1;
        base.scatterProgress = clamp((t - scatterStart) / TIMELINE.INTRO_SCATTER, 0, 1);
      }
      return base;
    }
    if (this.mode === 'middle') {
      base.phase = 'middle';
      base.elapsed = this.modeTime;
      return base;
    }
    if (this.mode === 'finale') {
      const ft = this.finaleTime;
      base.elapsed = ft;
      const bellStart = TIMELINE.FINALE_DUCK;
      const bellEnd = bellStart + TIMELINE.BELL_FINAL_OFFSET;
      const celebrateEnd = bellEnd + TIMELINE.CELEBRATE_HOLD;
      if (ft < bellStart) {
        base.phase = 'finale-duck';
        base.dim = smoothstep(0, 1, ft / bellStart) * 0.86;
      } else if (ft < bellEnd) {
        const bt = ft - bellStart;
        base.phase = 'finale-bells';
        base.dim = 0.86 + 0.04 * Math.sin((bt / bellEnd) * Math.PI);
        base.gatherProgress = clamp(bt / TIMELINE.GATHER_DURATION, 0, 1);
        base.morphProgress = clamp((bt - TIMELINE.MORPH_START) / TIMELINE.MORPH_DURATION, 0, 1);
      } else if (ft < celebrateEnd) {
        const ct = ft - bellEnd;
        base.phase = 'finale-celebrate';
        base.celebrateProgress = clamp(ct / TIMELINE.CELEBRATE_HOLD, 0, 1);
        base.dim = 0.86 * (1 - clamp(ct / 0.9, 0, 1));
        base.gatherProgress = 1;
        base.morphProgress = 1;
      } else {
        base.phase = 'finale-scatter';
        base.scatterProgress = clamp((ft - celebrateEnd) / TIMELINE.FINALE_SCATTER, 0, 1);
        base.gatherProgress = 1;
        base.morphProgress = 1;
      }
    }
    return base;
  }
}

export interface CountdownTarget {
  targetMs: number;
  year: number;
  adjusted: boolean;
}

/**
 * Real-countdown anchor: local midnight on January 1 of the target year.
 * If that midnight is already in the past (or the label is not a year), use
 * the next upcoming January 1 so the countdown can never run backwards.
 */
export function computeCountdownTarget(targetLabel: string, nowMs: number): CountdownTarget {
  const match = /(\d{4})/.exec(targetLabel);
  let adjusted = false;
  let year = match ? Number(match[1]) : new Date(nowMs).getFullYear();
  let targetMs = new Date(year, 0, 1, 0, 0, 0, 0).getTime();
  if (!match || targetMs <= nowMs) {
    adjusted = true;
    const currentYear = new Date(nowMs).getFullYear();
    year = currentYear + 1;
    targetMs = new Date(year, 0, 1, 0, 0, 0, 0).getTime();
    if (targetMs <= nowMs) {
      year += 1;
      targetMs = new Date(year, 0, 1, 0, 0, 0, 0).getTime();
    }
  }
  return { targetMs, year, adjusted };
}
