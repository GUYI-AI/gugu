/**
 * The sizes of pictures drawn from a message's words (`![](…)`), as this device last decoded them: a picture's box is
 * laid out from the first frame when it was drawn here before (MarkdownPicture), across restarts. localStorage, read
 * once per run; at most PICTURE_SIZES_MAX entries, the one remembered longest ago dropped first (remembering one again
 * makes it the newest). An entry is a key and two numbers: the whole index stays well under 200 KB.
 */
const KEY = 'gugu.picture-sizes.v1'
const PICTURE_SIZES_MAX = 2000

type PictureSize = { width: number; height: number }
let sizes: Map<string, [number, number]> | null = null

function index(): Map<string, [number, number]> {
  if (sizes) return sizes
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    sizes = new Map(Array.isArray(stored) ? stored.filter((row): row is [string, [number, number]] =>
      Array.isArray(row) && typeof row[0] === 'string' && Array.isArray(row[1]) && row[1].every((n: unknown) => Number.isFinite(n) && (n as number) > 0)) : [])
  } catch {
    sizes = new Map()
  }
  return sizes
}

export function knownPictureSize(key: string): PictureSize | undefined {
  const size = index().get(key)
  return size && { width: size[0], height: size[1] }
}

export function rememberPictureSize(key: string, { width, height }: PictureSize): void {
  if (!(width > 0 && height > 0)) return
  const all = index()
  const was = all.get(key)
  all.delete(key)
  all.set(key, [width, height])
  // A repeat decode refreshes eviction order; persist it with the next size change, not on every load.
  if (was?.[0] === width && was[1] === height) return
  while (all.size > PICTURE_SIZES_MAX) all.delete(all.keys().next().value!)
  try { localStorage.setItem(KEY, JSON.stringify([...all])) } catch { /* full storage: kept for this run only */ }
}

/** Tests: forget the run's copy so the next read is from storage. */
export function resetPictureSizesForTest(): void {
  sizes = null
}
