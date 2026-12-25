import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'

/**
 * @@@link-down - what is drawn while this computer (phone) has no link to the backend: only when the link's owner says it
 * is down (lib/connection/link), ❌ while it is not known. It states, it offers nothing: the program reconnects on its own
 * clock. The link to another machine is a different fact, with its own words (connectionState.ts).
 */

/** Said once on screen, on the phone: beside the conversation list's title, on its baseline, as secondary text. The title
 * gives way to nothing: where the words do not fit they wrap out of sight, whole, and the dot stands alone. */
export function NotConnected() {
  const { t } = useTranslation('common')
  if (useNetworkOnline()) return null
  return <span role="status" aria-label={t('link.down')} data-testid="link-down"
    className="gg-phone-link-down flex h-[var(--lh-caption)] min-w-0 flex-wrap gap-x-1 overflow-hidden text-[length:var(--font-caption)] font-normal leading-[var(--lh-caption)] tracking-normal text-[var(--text-secondary)]">
    <span className="grid h-full w-3 place-items-center"><span className="size-2 rounded-full bg-[var(--warn)]" /></span>
    <span className="self-baseline">{t('link.down')}</span>
  </span>
}

/** The same on the desktop, at the foot of the sidebar: a dot on my avatar, which says it alone on the rail (`alone`). */
export function NotConnectedDot({ alone }: { alone: boolean }) {
  const { t } = useTranslation('common')
  if (useNetworkOnline()) return null
  const said = alone ? { role: 'status', 'aria-label': t('link.down'), title: t('link.down'), 'data-testid': 'link-down' } : { 'aria-hidden': true }
  return <span {...said} className="absolute -bottom-0.5 -right-0.5 grid size-3 place-items-center rounded-full bg-[var(--bg)]"><span className="size-2 rounded-full bg-[var(--warn)]" /></span>
}

/** My name at the foot of the open sidebar; while the link is down the words take its place, whole or not at all (MeMenu.css .gg-me-trigger-down). */
export function NameOrNotConnected({ name }: { name: string }) {
  const { t } = useTranslation('common')
  if (useNetworkOnline()) return <span className="gg-me-trigger-name">{name}</span>
  return <span role="status" title={t('link.down')} data-testid="link-down" className="gg-me-trigger-name gg-me-trigger-down">{t('link.down')}</span>
}

/**
 * The place of a list, page or section the backend has not answered yet: while the link is down, why it is empty; otherwise
 * its own placeholder (`children`). What this computer answers itself is never put in it. A one-line value (a count, a
 * name) keeps its neutral bar.
 */
export function AwaitingNetwork({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common')
  if (useNetworkOnline()) return <>{children}</>
  return (
    <span role="status" data-testid="awaiting-network" className="flex flex-col gap-1 p-2 text-center text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--text-secondary)]">
      <span>{t('link.waiting')}</span>
      <span className="text-[length:var(--font-caption)] leading-[var(--lh-caption)]">{t('link.waitingHint')}</span>
    </span>
  )
}
