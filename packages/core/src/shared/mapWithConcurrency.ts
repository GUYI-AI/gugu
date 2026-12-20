/**
 * How many independent requests one read (one table's chunks, one send's files) sends at once: enough to overlap the
 * round trips, few enough that a long list never opens a request per item.
 */
export const REQUEST_CONCURRENCY = 4

/**
 * `map` over `items`, at most `concurrency` at a time, the results in the order of `items`. The first failure is the
 * whole call's, as `mapper` threw it: the ones already running finish, and none starts after it.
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
  let failed = false
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++
      try {
        results[index] = await mapper(items[index]!, index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}
