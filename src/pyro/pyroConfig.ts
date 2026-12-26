import type { RenderProfile } from '../render/PerformanceGovernor';

/** Hard GPU ceilings — derived budgets always stay at or below these. */
export const PYRO_MAX_SPARKS = 80_000;
export const PYRO_MAX_RIBBON_SEGMENTS = 18_000;
export const PYRO_MAX_ROCKETS = 96;
export const PYRO_MAX_SMOKE = 420;
export const PYRO_MAX_CORES = 48;
export const PYRO_MAX_TRAIL = 7;

export type PyroTier = 'low' | 'medium' | 'high';

export interface PyroBudget {
  tier: PyroTier;
  sparkLimit: number;
  ribbonLimit: number;
  rocketLimit: number;
  smokeLimit: number;
  coreLimit: number;
  particleScale: number;
  smokeScale: number;
}

const BUDGETS: Record<PyroTier, PyroBudget> = {
  high: {
    tier: 'high',
    sparkLimit: 80_000,
    ribbonLimit: 18_000,
    rocketLimit: 96,
    smokeLimit: 420,
    coreLimit: 48,
    particleScale: 1,
    smokeScale: 1,
  },
  medium: {
    tier: 'medium',
    sparkLimit: 45_000,
    ribbonLimit: 10_500,
    rocketLimit: 64,
    smokeLimit: 240,
    coreLimit: 32,
    particleScale: 0.72,
    smokeScale: 0.66,
  },
  low: {
    tier: 'low',
    sparkLimit: 22_000,
    ribbonLimit: 5_400,
    rocketLimit: 44,
    smokeLimit: 120,
    coreLimit: 20,
    particleScale: 0.46,
    smokeScale: 0.38,
  },
};

export function pyroTierFor(profile: Pick<RenderProfile, 'maxParticles'>): PyroTier {
  if (profile.maxParticles >= 70_000) return 'high';
  if (profile.maxParticles >= 35_000) return 'medium';
  return 'low';
}

export function budgetForTier(tier: PyroTier): PyroBudget {
  return { ...BUDGETS[tier] };
}

export function derivePyroBudget(profile: RenderProfile): PyroBudget {
  const tier = pyroTierFor(profile);
  const base = BUDGETS[tier];
  return {
    ...base,
    sparkLimit: Math.min(base.sparkLimit, Math.max(4_000, Math.floor(profile.maxParticles))),
    particleScale: Math.min(base.particleScale, Math.max(0.25, profile.particleScale)),
    smokeScale: Math.min(base.smokeScale, Math.max(0.2, profile.smokeScale)),
  };
}

export function scaleCount(base: number, scale: number, minimum = 1): number {
  return Math.max(minimum, Math.round(base * scale));
}
