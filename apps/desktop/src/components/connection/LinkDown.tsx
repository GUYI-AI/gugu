import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { ConnectionStatus } from './ConnectionStatus'

/**
 * @@@link-down - what is drawn while this computer (phone) has no link to the backend: only when the link's owner says it
 * is down (lib/connection/link), ❌ while it is not known. It states, it offers nothing: the program reconnects on its own
 * clock. The link to another machine is a different fact, with its own words (connectionState.ts).
 */

/** Said once on screen: at the foot of the desktop's sidebar by my name (`dot`: folded, on my avatar), on the phone beside the conversation list's title. */
export function NotConnected({ dot = false }: { dot?: boolean }) {
  const { t } = useTranslation('common')
  if (useNetworkOnline()) return null
  if (!dot) return <ConnectionStatus state="device_offline" word={t('link.down')} testId="link-down" />
  return <span role="status" aria-label={t('link.down')} title={t('link.down')} data-testid="link-down" data-state="device_offline"
    className="gg-conn-glyph absolute -bottom-0.5 -right-0.5 rounded-full bg-[var(--bg)]"><span className="gg-conn-glyph-inner" /></span>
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
