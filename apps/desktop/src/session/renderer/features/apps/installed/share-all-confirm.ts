import { updateOwnSettingsKey, useOwnUserSetting } from '@/lib/ownSettings'
import type { Reading } from '@/lib/replica'

/** Account setting: this person has once confirmed giving an imported source's skills to every agent. */
const KEY = 'skillsShareAllConfirmed'

export function useShareAllConfirmed(userId: string | null): Reading<boolean> {
  return useOwnUserSetting(userId, (config) => config[KEY] === true)
}

export function rememberShareAllConfirmed(userId: string): Promise<unknown> {
  return updateOwnSettingsKey(userId, 'user', KEY, () => true)
}

/**
 * An imported source's switch (Only X / All agents) was pressed. The first 「All agents」 an account ever picks asks first:
 * `ask(go)` shows the confirmation and calls `go` only on confirm, which remembers the answer and then shares. Until then
 * nothing is saved, so the switch stays where it was. Later presses, and 「Only X」 always, apply at once.
 */
export function pickShare(value: string | undefined, { shared, confirmed, ask, remember, share }: {
  shared: boolean
  /** false while the setting is unread or unreadable: asking once more is the safe side. */
  confirmed: boolean
  ask: (go: () => void) => void
  /** Settles once the answer is saved or its failure logged; a lost answer only means asking again next time. */
  remember: () => Promise<void>
  share: (all: boolean) => void
}): void {
  if (!value || (value === 'all') === shared) return
  if (value === 'all' && !confirmed) {
    ask(() => { void remember().then(() => share(true)) })
    return
  }
  share(value === 'all')
}
