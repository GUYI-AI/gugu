import { useCallback, useState } from 'react'

type Kind = 'attachments' | 'expressions'
/** `falls`: closed, still on screen until its motion ends. `returns`: opened again from wherever it had fallen to. */
export type PhoneTrayMotion = 'rises' | 'returns' | 'falls' | undefined
type Tray = { kind: Kind; scope: string; turn: number; motion: PhoneTrayMotion }

/**
 * What the signed phone tray shows, which outlives the open picker by its 250ms fall. Each opening is a new `turn`:
 * the caller keys the content by it, so a quick close and reopen reads the photos again.
 */
export function usePhoneTray({ animated, open, scope, keyboardUp }: { animated: boolean; open: Kind | null; scope: string; keyboardUp: boolean }) {
  const [tray, setTray] = useState<Tray | null>(null)
  let next = tray
  if (open && (!tray || tray.scope !== scope)) {
    // A keyboard that is up already holds the editor in place; the tray is uncovered as it leaves.
    next = { kind: open, scope, turn: (tray?.turn ?? 0) + 1, motion: animated && !keyboardUp ? 'rises' : undefined }
  } else if (open && tray && tray.motion === 'falls') next = { kind: open, scope, turn: tray.turn + 1, motion: 'returns' }
  else if (open && tray && tray.kind !== open) next = { ...tray, kind: open }
  else if (!open && tray && tray.motion !== 'falls') next = animated && tray.scope === scope && !keyboardUp ? { ...tray, motion: 'falls' } : null
  else if (!open && tray && (!animated || tray.scope !== scope)) next = null
  if (next !== tray) setTray(next)
  const onFallen = useCallback(() => setTray(current => current?.motion === 'falls' ? null : current), [])
  return { tray: next, onFallen }
}
