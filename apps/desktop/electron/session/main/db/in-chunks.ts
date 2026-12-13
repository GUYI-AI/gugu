/**
 * @@@in-chunks - Bound-parameter lists stay under SQLite's limit (32,766): a read keyed by `IN (…)` runs once per slice
 * of at most `IN_CHUNK` values and the rows are concatenated. For reads whose rows each belong to exactly one key.
 */
export const IN_CHUNK = 500;

export function inChunks<T, R>(values: readonly T[], read: (chunk: T[]) => R[]): R[] {
  const rows: R[] = [];
  for (let i = 0; i < values.length; i += IN_CHUNK) rows.push(...read(values.slice(i, i + IN_CHUNK)));
  return rows;
}
