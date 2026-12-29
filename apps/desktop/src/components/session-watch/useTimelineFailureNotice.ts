import { useEffect, useRef } from 'react'
import { useToast } from '@/components/toastContext'
import { dismissNotice, notify } from '@/lib/notices'
import { messageForUser } from '@/lib/userFacingError'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'

/**
 * Read recovery is automatic. `restart.error` is what this page's own restart call raised. A journal behind a disk not
 * connected (`journal`, host `journal_unreachable`) is not read again by itself: it is said where it is, on which machine
 * (`device`; null: this one), with a retry (`reload`).
 */
export function useTimelineFailureNotice(key: string, readError: string | null, restart: {
  error: string | null; busy: boolean
}, journal: { link: string; device: string | null; reload: () => void } | null = null) {
  const { toast } = useToast()
  const reported = useRef<{ key: string; kind: 'read' | 'journal' | null }>({ key, kind: null })
  const active = useRef<string | null>(key)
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
  const error = restart.error ?? readError
  const kind = journal && !restart.error ? 'journal' : 'read'
  const link = journal?.link ?? null
  const device = journal?.device ?? null
  useEffect(() => {
    if (reported.current.key !== key) { reported.current = { key, kind: null }; return }
    if (!error || restart.busy) {
      reported.current.kind = null
      if (notice.current !== null) dismissNotice(notice.current)
      notice.current = null
      return
    }
    if (reported.current.kind === kind) return
    reported.current.kind = kind
    if (notice.current !== null) dismissNotice(notice.current)
    notice.current = null
    if (kind === 'journal' && link !== null) {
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
  }, [key, error, kind, link, device, restart.busy, toast])
}
