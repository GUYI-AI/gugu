import { useCallback, useState } from 'react'

type Kind = 'attachments' | 'expressions'
/** `falls`: closed, still on screen until its motion ends. `returns`: opened again from wherever it had fallen to. */
export type PhoneTrayMotion = 'rises' | 'returns' | 'falls' | undefined
type Tray = { kind: Kind; scope: string; turn: number; motion: PhoneTrayMotion }

function openTray(tray: Tray | null, kind: Kind, scope: string, rises: boolean): Tray {
  if (!tray || tray.scope !== scope) return { kind, scope, turn: (tray?.turn ?? 0) + 1, motion: rises ? 'rises' : undefined }
  if (tray.motion === 'falls') return { kind, scope, turn: tray.turn + 1, motion: 'returns' }
  return tray.kind === kind ? tray : { ...tray, kind }
}

/**
 * What the signed phone tray shows, which outlives the open picker by its 250ms fall. Each opening is a new `turn`:
 * the caller keys the content by it, so a quick close and reopen reads the photos again.
 */
export function usePhoneTray({ animated, open, scope, keyboardUp }: { animated: boolean; open: Kind | null; scope: string; keyboardUp: boolean }) {
  const [tray, setTray] = useState<Tray | null>(null)
  const closeTray = (current: Tray): Tray | null => {
    // The IME can take the slot after the no-resize timeout has already started a fall.
    if (keyboardUp || !animated || current.scope !== scope) return null
    return current.motion === 'falls' ? current : { ...current, motion: 'falls' }
  }
  // A keyboard that is up already holds the editor in place; the tray is uncovered as it leaves.
  const next = open ? openTray(tray, open, scope, animated && !keyboardUp) : tray && closeTray(tray)
  if (next !== tray) setTray(next)
  const onFallen = useCallback(() => setTray(current => current?.motion === 'falls' ? null : current), [])
  return { tray: next, onFallen }
}
