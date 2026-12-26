import { useEffect, useRef } from 'react'
import { useToast } from '@/components/toastContext'
import { dismissNotice, notify } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'

/**
 * Read recovery is automatic; retrying an agent bootstrap remains an explicit user action. `startup.error` is already said
 * for people. A journal behind a disk not connected (`journal`, host `journal_unreachable`) is not read again by itself:
 * it is said where it is, on which machine (`device`; null: this one), with a retry (`reload`).
 */
export function useTimelineFailureNotice(key: string, readError: string | null, startup: {
  error: string | null; busy: boolean; retry: (() => Promise<void>) | null
}, journal: { link: string; device: string | null; reload: () => void } | null = null) {
  const { toast } = useToast()
  const reported = useRef<{ key: string; kind: 'read' | 'startup' | 'journal' | null }>({ key, kind: null })
  const active = useRef<string | null>(key)
  const latest = useRef(startup.retry)
  latest.current = startup.retry
  const reload = useRef(journal?.reload)
  reload.current = journal?.reload
  const notice = useRef<string | null>(null)
  useEffect(() => {
    active.current = key
    return () => {
      active.current = null
      if (notice.current !== null) dismissNotice(notice.current)
      notice.current = null
    }
  }, [key])
  const error = startup.error ?? readError
  const kind = startup.error && startup.retry ? 'startup' : journal && !startup.error ? 'journal' : 'read'
  const link = journal?.link ?? null
  const device = journal?.device ?? null
  useEffect(() => {
    if (reported.current.key !== key) { reported.current = { key, kind: null }; return }
    if (!error || startup.busy) {
      reported.current.kind = null
      if (notice.current !== null) dismissNotice(notice.current)
      notice.current = null
      return
    }
    if (reported.current.kind === kind) return
    reported.current.kind = kind
    if (notice.current !== null) dismissNotice(notice.current)
    notice.current = null
    if (kind === 'startup') {
      const noticeKey = `timeline-startup:${crypto.randomUUID()}`
      notice.current = noticeKey
      // Already a line for people (useSessionRestart): a failed start shows its error as is, like the desktop panel.
      notify({ key: noticeKey, title: error, tier: 'error', action: {
        label: translateSessionMessage('transcript.condition.restartAgent'),
        onClick: () => { if (active.current === key) void latest.current?.() },
      } })
    } else if (kind === 'journal' && link !== null) {
      const noticeKey = `timeline-journal:${crypto.randomUUID()}`
      notice.current = noticeKey
      // Stays until the record is read or the page is left: connecting a disk takes longer than an error's dwell.
      notify({ key: noticeKey, tier: 'error', duration: Infinity, title: device === null
        ? translateSessionMessage('transcript.condition.journalUnreachable', { link })
        : translateSessionMessage('transcript.condition.journalUnreachableOn', { link, device }), action: {
        label: translateSessionMessage('transcript.condition.retry'),
        onClick: () => { if (active.current === key) reload.current?.() },
      } })
    } else toast(messageForUser(error), 'error')
  }, [key, error, kind, link, device, startup.busy, toast])
}
