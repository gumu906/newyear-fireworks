import type { PaletteName, ShellType } from './FireworkCatalog';

/**
 * One authored beat of the midnight climax.
 *
 * `at` is measured in seconds after the final bell / midnight instant:
 * - `burst`: explode instantly at `at` (used for the time-zero wall of fire).
 * - `shell`: lift off from the bay at `at`, then burst after `travel` seconds.
 *
 * `countScale` trims the sparks per bloom. The climax deliberately runs every
 * cue below full density: dozens of full-count shells overlap here, and
 * untrimmed counts wash the skyline into a white wall instead of readable
 * peonies, rings and willows.
 */
export interface FinaleClimaxShot {
  at: number;
  x: number;
  y: number;
  kind: ShellType;
  scale: number;
  palette: PaletteName;
  mode: 'burst' | 'shell';
  distance: number;
  travel?: number;
  countScale: number;
}

/**
 * Instant midnight wall of fire.
 *
 * Fifteen opens cover the whole camera frustum: far flanks, upper corners,
 * crown, two lower wings, inner rings and a slightly brighter royal centre.
 * Half of the cast are short-tail peonies and rings, so the first second reads
 * as distinct flowers rather than one continuous sheet of ribbons.
 */
export const FINALE_ZERO_SHOTS: readonly FinaleClimaxShot[] = [
  { at: 0, x: 0, y: 0.46, kind: 'chrysanthemum', scale: 1.38, palette: 'royal', mode: 'burst', distance: 78, countScale: 0.86 },
  { at: 0, x: -0.62, y: 0.48, kind: 'willow', scale: 1.22, palette: 'gold', mode: 'burst', distance: 76, countScale: 0.74 },
  { at: 0, x: 0.62, y: 0.48, kind: 'willow', scale: 1.22, palette: 'gold', mode: 'burst', distance: 76, countScale: 0.74 },
  { at: 0, x: -0.31, y: 0.66, kind: 'peony', scale: 1.18, palette: 'aqua', mode: 'burst', distance: 82, countScale: 0.66 },
  { at: 0, x: 0.31, y: 0.66, kind: 'peony', scale: 1.18, palette: 'rose', mode: 'burst', distance: 82, countScale: 0.66 },
  { at: 0, x: -0.84, y: 0.32, kind: 'chrysanthemum', scale: 1.12, palette: 'violet', mode: 'burst', distance: 85, countScale: 0.64 },
  { at: 0, x: 0.84, y: 0.32, kind: 'chrysanthemum', scale: 1.12, palette: 'crimson', mode: 'burst', distance: 85, countScale: 0.64 },
  { at: 0, x: -0.76, y: 0.72, kind: 'peony', scale: 1.1, palette: 'snow', mode: 'burst', distance: 88, countScale: 0.62 },
  { at: 0, x: 0.76, y: 0.72, kind: 'peony', scale: 1.1, palette: 'peach', mode: 'burst', distance: 88, countScale: 0.62 },
  { at: 0, x: 0, y: 0.76, kind: 'peony', scale: 1.26, palette: 'gold', mode: 'burst', distance: 80, countScale: 0.7 },
  { at: 0, x: -0.56, y: 0.1, kind: 'peony', scale: 1.2, palette: 'rose', mode: 'burst', distance: 82, countScale: 0.64 },
  { at: 0, x: 0.56, y: 0.1, kind: 'peony', scale: 1.2, palette: 'aqua', mode: 'burst', distance: 82, countScale: 0.64 },
  { at: 0, x: -0.27, y: 0.26, kind: 'ring', scale: 1.12, palette: 'gold', mode: 'burst', distance: 78, countScale: 0.7 },
  { at: 0, x: 0.27, y: 0.26, kind: 'doubleRing', scale: 1.12, palette: 'rose', mode: 'burst', distance: 78, countScale: 0.7 },
  { at: 0, x: 0, y: 0.12, kind: 'chrysanthemum', scale: 1.2, palette: 'royal', mode: 'burst', distance: 84, countScale: 0.68 },
];

/**
 * Wave A — lighter counter-volley that leaps into the gaps around +1.12s to
 * +1.52s, while the larger zero-second flowers are thinning. Smaller scales
 * keep these accents behind the main wall of fire instead of burying it.
 */
const WAVE_A: readonly FinaleClimaxShot[] = [
  { at: 0.14, x: -0.76, y: 0.62, kind: 'peony', scale: 0.96, palette: 'aqua', mode: 'shell', distance: 80, travel: 0.98, countScale: 0.54 },
  { at: 0.16, x: 0.76, y: 0.62, kind: 'peony', scale: 0.96, palette: 'rose', mode: 'shell', distance: 80, travel: 0.98, countScale: 0.54 },
  { at: 0.2, x: -0.46, y: 0.1, kind: 'chrysanthemum', scale: 0.88, palette: 'royal', mode: 'shell', distance: 84, travel: 1.04, countScale: 0.52 },
  { at: 0.22, x: 0.46, y: 0.1, kind: 'chrysanthemum', scale: 0.88, palette: 'royal', mode: 'shell', distance: 84, travel: 1.04, countScale: 0.52 },
  { at: 0.24, x: -0.4, y: 0.72, kind: 'peony', scale: 0.9, palette: 'peach', mode: 'shell', distance: 86, travel: 1.08, countScale: 0.5 },
  { at: 0.26, x: 0.4, y: 0.72, kind: 'peony', scale: 0.9, palette: 'violet', mode: 'shell', distance: 86, travel: 1.08, countScale: 0.5 },
  { at: 0.28, x: 0, y: 0.34, kind: 'ring', scale: 0.94, palette: 'gold', mode: 'shell', distance: 76, travel: 1.12, countScale: 0.6 },
  { at: 0.3, x: -0.84, y: 0.32, kind: 'glitter', scale: 0.86, palette: 'aqua', mode: 'shell', distance: 86, travel: 1.1, countScale: 0.48 },
  { at: 0.32, x: 0.84, y: 0.32, kind: 'glitter', scale: 0.86, palette: 'rose', mode: 'shell', distance: 86, travel: 1.1, countScale: 0.48 },
  { at: 0.34, x: 0, y: 0.66, kind: 'crossette', scale: 0.94, palette: 'royal', mode: 'shell', distance: 80, travel: 1.18, countScale: 0.56 },
];

/**
 * Wave B — second bloom, a little slower. It mixes ring/heart/palm figures
 * along both wings and lands around +1.70s to +2.16s as the early sparks fade.
 */
const WAVE_B: readonly FinaleClimaxShot[] = [
  { at: 0.72, x: -0.64, y: 0.52, kind: 'chrysanthemum', scale: 0.98, palette: 'violet', mode: 'shell', distance: 80, travel: 0.98, countScale: 0.56 },
  { at: 0.74, x: 0.64, y: 0.52, kind: 'chrysanthemum', scale: 0.98, palette: 'peach', mode: 'shell', distance: 80, travel: 0.98, countScale: 0.56 },
  { at: 0.78, x: -0.26, y: 0.3, kind: 'ring', scale: 0.93, palette: 'aqua', mode: 'shell', distance: 76, travel: 1.08, countScale: 0.6 },
  { at: 0.8, x: 0.26, y: 0.3, kind: 'doubleRing', scale: 0.93, palette: 'gold', mode: 'shell', distance: 76, travel: 1.08, countScale: 0.6 },
  { at: 0.82, x: 0, y: 0.6, kind: 'heart', scale: 0.96, palette: 'rose', mode: 'shell', distance: 78, travel: 1.06, countScale: 0.62 },
  { at: 0.86, x: -0.82, y: 0.62, kind: 'palm', scale: 0.9, palette: 'gold', mode: 'shell', distance: 86, travel: 1.12, countScale: 0.62 },
  { at: 0.88, x: 0.82, y: 0.62, kind: 'palm', scale: 0.9, palette: 'gold', mode: 'shell', distance: 86, travel: 1.12, countScale: 0.62 },
  { at: 0.9, x: -0.5, y: 0.08, kind: 'peony', scale: 0.98, palette: 'crimson', mode: 'shell', distance: 82, travel: 1.1, countScale: 0.55 },
  { at: 0.92, x: 0.5, y: 0.08, kind: 'peony', scale: 0.98, palette: 'royal', mode: 'shell', distance: 82, travel: 1.1, countScale: 0.55 },
  { at: 0.96, x: 0, y: 0.14, kind: 'saturn', scale: 0.98, palette: 'aqua', mode: 'shell', distance: 80, travel: 1.2, countScale: 0.58 },
];

/**
 * Wave C — golden weeping willows take over from the sharp blossoms and give
 * the show its long, slow exhale (+2.81s to +3.07s). They keep more sparks
 * than the earlier waves because the drooping curtain is the main event here.
 */
const WAVE_C: readonly FinaleClimaxShot[] = [
  { at: 1.55, x: -0.68, y: 0.54, kind: 'willow', scale: 1.16, palette: 'gold', mode: 'shell', distance: 78, travel: 1.26, countScale: 0.82 },
  { at: 1.6, x: 0.68, y: 0.54, kind: 'willow', scale: 1.16, palette: 'gold', mode: 'shell', distance: 78, travel: 1.26, countScale: 0.82 },
  { at: 1.68, x: 0, y: 0.44, kind: 'kamuro', scale: 1.26, palette: 'gold', mode: 'shell', distance: 78, travel: 1.34, countScale: 0.86 },
  { at: 1.75, x: -0.34, y: 0.66, kind: 'willow', scale: 1.04, palette: 'peach', mode: 'shell', distance: 84, travel: 1.2, countScale: 0.76 },
  { at: 1.78, x: 0.34, y: 0.66, kind: 'willow', scale: 1.04, palette: 'gold', mode: 'shell', distance: 84, travel: 1.2, countScale: 0.76 },
  { at: 1.84, x: -0.55, y: 0.22, kind: 'palm', scale: 1.0, palette: 'gold', mode: 'shell', distance: 82, travel: 1.1, countScale: 0.7 },
  { at: 1.87, x: 0.55, y: 0.22, kind: 'palm', scale: 1.0, palette: 'gold', mode: 'shell', distance: 82, travel: 1.1, countScale: 0.7 },
  { at: 1.92, x: 0, y: 0.18, kind: 'chrysanthemum', scale: 0.96, palette: 'snow', mode: 'shell', distance: 82, travel: 1.15, countScale: 0.5 },
];

/**
 * Wave D — sparse sparkling afterglow. These are the last lift-offs (all in
 * the air by +2.42s); their embers are timed to finish with the scatter.
 */
const WAVE_D: readonly FinaleClimaxShot[] = [
  { at: 2.08, x: -0.78, y: 0.36, kind: 'glitter', scale: 0.9, palette: 'gold', mode: 'shell', distance: 84, travel: 1.26, countScale: 0.5 },
  { at: 2.12, x: 0.78, y: 0.36, kind: 'glitter', scale: 0.9, palette: 'gold', mode: 'shell', distance: 84, travel: 1.26, countScale: 0.5 },
  { at: 2.18, x: -0.4, y: 0.68, kind: 'strobe', scale: 0.86, palette: 'snow', mode: 'shell', distance: 86, travel: 1.2, countScale: 0.5 },
  { at: 2.22, x: 0.4, y: 0.68, kind: 'strobe', scale: 0.86, palette: 'snow', mode: 'shell', distance: 86, travel: 1.2, countScale: 0.5 },
  { at: 2.28, x: 0, y: 0.56, kind: 'willow', scale: 1.06, palette: 'gold', mode: 'shell', distance: 80, travel: 1.36, countScale: 0.74 },
  { at: 2.34, x: -0.48, y: 0.12, kind: 'glitter', scale: 0.86, palette: 'gold', mode: 'shell', distance: 84, travel: 1.24, countScale: 0.46 },
  { at: 2.38, x: 0.48, y: 0.12, kind: 'glitter', scale: 0.86, palette: 'gold', mode: 'shell', distance: 84, travel: 1.24, countScale: 0.46 },
  { at: 2.42, x: 0, y: 0.26, kind: 'glitter', scale: 0.9, palette: 'royal', mode: 'shell', distance: 82, travel: 1.28, countScale: 0.48 },
];

export const FINALE_CLIMAX_SHELLS: readonly FinaleClimaxShot[] = [
  ...WAVE_A,
  ...WAVE_B,
  ...WAVE_C,
  ...WAVE_D,
];

/** Complete cue sheet: 15 instant blooms + 36 rising shells = 51 shots. */
export const FINALE_CLIMAX_SHOTS: readonly FinaleClimaxShot[] = [
  ...FINALE_ZERO_SHOTS,
  ...FINALE_CLIMAX_SHELLS,
];

/** Last scheduled lift-off (seconds after midnight). */
export const FINALE_CLIMAX_LAST_LAUNCH_AT = FINALE_CLIMAX_SHOTS.reduce(
  (latest, shot) => Math.max(latest, shot.at),
  0,
);
