/** Fold motion; stories tune it. */
export const collapseAnimationDefaults = { durationMs: 200 };

export function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

export function defaultReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
