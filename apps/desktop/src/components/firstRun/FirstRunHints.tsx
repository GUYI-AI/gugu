import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useMobileShell } from '@/hooks/useMobileShell'
import { allFirstRunHintsDismissed, dismissFirstRunHints, parseFirstRunHints, type FirstRunHintId } from '@/lib/firstRunHints'
import { useOwnUserSetting } from '@/lib/ownSettings'
import { queryClient } from '@/lib/replica'
import { rendererLogger } from '@/lib/log'
import { HINT_ENTRIES, deviceHintsDismissed, useFirstRunHintTargets } from './firstRunHintTargets'

const log = rendererLogger('first-run/hints')
const saveRetry = { retry: 3, retryDelay: (attempt: number) => Math.min(1000 * 2 ** attempt, 30_000) }

/** The first-run hints' progress: the use of each hinted entry, saved on the account (reads/writes must succeed before claiming progress). */
export function FirstRunHints({ userId }: { userId: string }) {
  const device = useMobileShell() ? 'phone' : 'desktop'
  // The account's `user` row (shared with the product tour). A failed read shows no hint this time (an error reading).
  const progress = useOwnUserSetting(userId, parseFirstRunHints)
  const read = progress.state === 'value' ? progress.value : null
  const targets = useFirstRunHintTargets(device, read !== null && !deviceHintsDismissed(device, read))
  const [pending, setPending] = useState<FirstRunHintId[]>([])
  // Retire the current encounter, not every hint currently on screen in a chain.
  // Another hint can appear when its entry is encountered on a later page/visit.
  const suppressed = useRef(new Set<HTMLElement>())
  for (const anchor of suppressed.current) if (!targets.some((target) => target.anchor === anchor)) suppressed.current.delete(anchor)
  const save = useMutation({
    mutationFn: (ids: readonly FirstRunHintId[]) => dismissFirstRunHints(userId, ids),
    ...saveRetry,
    onError: (error) => log.warn({ error: String(error) }, 'First-run hint progress save failed'),
    onSuccess: (next) => setPending((ids) => ids.filter((id) => !next.dismissed.includes(id))),
  }, queryClient)
  const unsaved = pending.filter((id) => !read?.dismissed.includes(id))
  useEffect(() => {
    if (read && unsaved.length && !save.isPending && !save.isError) save.mutate(unsaved)
  }, [read, unsaved, save])

  const retire = (id: FirstRunHintId) => {
    targets.forEach((target) => suppressed.current.add(target.anchor))
    setPending((ids) => ids.includes(id) ? ids : [...ids, id])
  }
  // Capture use even while the account read is pending, and before a pushed page removes its entry.
  useEffect(() => {
    if (progress.state === 'value' && (!progress.value || allFirstRunHintsDismissed(progress.value))) return
    const used = (event: Event) => {
      const element = event.target instanceof Element ? event.target : null
      if (!element || element.closest('[disabled], [aria-disabled="true"]')) return
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ' && !(element.closest('[role="tab"]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))) return
      const entry = HINT_ENTRIES[device].find((item) => element.closest(item.use))
      if (entry) retire(entry.id)
    }
    document.addEventListener('click', used, true)
    document.addEventListener('keydown', used, true)
    return () => {
      document.removeEventListener('click', used, true)
      document.removeEventListener('keydown', used, true)
    }
  })

  // No entry draws its hint any more (every anchor is null since the personal assistant's entry retired): the hints only
  // record the use of their entries, so progress still carries across devices.
  return null
}
