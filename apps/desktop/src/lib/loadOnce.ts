/** Share work in flight and its successful value. Only a caller can start another attempt. */
export function loadOnce<Args extends unknown[], T>(load: (...args: Args) => Promise<T>) {
  let current: Promise<T> | undefined
  return (...args: Args): Promise<T> => {
    if (current) return current
    const attempt = load(...args).catch((error: unknown) => {
      if (current === attempt) current = undefined
      throw error
    })
    current = attempt
    return attempt
  }
}

/** Map or WeakMap. The owner can clear or replace a key while an old attempt is still settling. */
export function loadFor<K, T>(
  cache: { get(key: K): Promise<T> | undefined; set(key: K, value: Promise<T>): void; delete(key: K): boolean },
  key: K,
  load: () => Promise<T>,
): Promise<T> {
  const current = cache.get(key)
  if (current) return current
  const attempt = load().catch((error: unknown) => {
    if (cache.get(key) === attempt) cache.delete(key)
    throw error
  })
  cache.set(key, attempt)
  return attempt
}
