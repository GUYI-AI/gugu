/**
 * How many independent requests one read (one table's chunks, one send's files) sends at once: enough to overlap the
 * round trips, few enough that a long list never opens a request per item.
 */
export const REQUEST_CONCURRENCY = 4

/**
 * `map` over `items`, at most `concurrency` at a time, the results in the order of `items`. The first failure is the
 * whole call's, as `mapper` threw it, once every item already running has finished: none starts after it, and the call
 * never settles while one of its items is still at work (a caller that retries meets none of the first try's).
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  mapper: (item: T, index: number) => Promise<R>,
  concurrency: number = REQUEST_CONCURRENCY,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency <= 0) {
    throw new Error(`mapWithConcurrency: concurrency must be a positive integer, got ${concurrency}`)
  }
  const results = new Array<R>(items.length)
  let next = 0
  const failures: unknown[] = []
  const worker = async () => {
    while (failures.length === 0 && next < items.length) {
      const index = next++
      try {
        results[index] = await mapper(items[index]!, index)
      } catch (error) {
        if (failures.length === 0) failures.push(error)
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  if (failures.length > 0) throw failures[0]
  return results
}
