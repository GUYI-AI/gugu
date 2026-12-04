/** Keep retry timing independent of either filesystem watcher implementation. */
export function watchRetryDelay(attempts: number): number {
  return Math.min(250 * 2 ** attempts, 30_000);
}
