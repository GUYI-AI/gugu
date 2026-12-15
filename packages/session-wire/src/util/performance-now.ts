export function performanceNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
