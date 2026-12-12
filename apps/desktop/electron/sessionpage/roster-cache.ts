export function cacheString(cache: Record<string, unknown> | null | undefined, key: string): string {
  const value = cache?.[key]
  return typeof value === 'string' ? value : ''
}
