import { useCallback, useState } from 'react'

/** `falls`: closed, still on screen until its motion ends. `returns`: opened again from wherever it had fallen to. */
export type PhoneTrayMotion = 'rises' | 'returns' | 'falls' | undefined
type Tray = { scope: string; turn: number; motion: PhoneTrayMotion }

function openTray(tray: Tray | null, scope: string, rises: boolean): Tray {
  if (!tray || tray.scope !== scope) return { scope, turn: (tray?.turn ?? 0) + 1, motion: rises ? 'rises' : undefined }
  if (tray.motion === 'falls') return { scope, turn: tray.turn + 1, motion: 'returns' }
  return tray
}

/**
 * What the signed phone tray shows, which outlives the open picker by its 250ms fall. Each opening is a new `turn`:
 * the caller keys the content by it, so reopening starts a fresh expression picker.
 */
export function usePhoneTray({ animated, open, scope, keyboardUp }: { animated: boolean; open: boolean; scope: string; keyboardUp: boolean }) {
  const [tray, setTray] = useState<Tray | null>(null)
  const closeTray = (current: Tray): Tray | null => {
    // The IME can take the slot after the no-resize timeout has already started a fall.
    if (keyboardUp || !animated || current.scope !== scope) return null
    return current.motion === 'falls' ? current : { ...current, motion: 'falls' }
  }
  // A keyboard that is up already holds the editor in place; the tray is uncovered as it leaves.
  const next = open ? openTray(tray, scope, animated && !keyboardUp) : tray && closeTray(tray)
  if (next !== tray) setTray(next)
  const onFallen = useCallback(() => setTray(current => current?.motion === 'falls' ? null : current), [])
  return { tray: next, onFallen }
}
