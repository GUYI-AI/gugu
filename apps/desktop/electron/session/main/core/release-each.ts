/** Releases every one, whichever of them fails; then throws what failed. */
export function releaseEach<T>(held: Iterable<T>, release: (one: T) => void, message: string): void {
  const failures: unknown[] = [];
  for (const one of held) {
    try { release(one); } catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}
