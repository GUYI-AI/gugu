// Which screens the person was on, for a crash report. Kept outside React: the crash unmounts the tree that knows it.
export type Screen = Record<string, string | boolean | null | undefined>

const MAX_SCREENS = 30
const trail: string[] = []
let last = ''

/** Called while the shell renders, so the screen whose render then throws is already recorded. */
export function noteScreen(screen: Screen): void {
  const key = JSON.stringify(screen)
  if (key === last) return
  last = key
  trail.push(`${new Date().toISOString()} ${key}`)
  if (trail.length > MAX_SCREENS) trail.shift()
}

/** Oldest first; the last entry is the screen on show. */
export function screenTrail(): string[] {
  return [...trail]
}
