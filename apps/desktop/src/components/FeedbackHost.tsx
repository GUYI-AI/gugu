import { useEffect, useState } from 'react'
import { rendererLogger } from '../lib/log'
import { UI_EVENTS } from '../lib/uiEvents'
import { platform } from '../platform'
import { FeedbackModal } from './FeedbackModal'
import type { FeedbackAttachments, FeedbackContext } from '../../shared/feedback-attachments'

type Opened = { context: FeedbackContext; attachments: FeedbackAttachments | 'failed' | null }

const log = rendererLogger('feedback')

/**
 * Every feedback entry (an error turn, the avatar menu, settings, the session menus) opens this one form, on desktop
 * and mobile alike. The attachments are gathered before the form draws, so the window screenshot shows what the
 * person saw rather than the form.
 */
export function FeedbackHost() {
  const [opened, setOpened] = useState<Opened | null>(null)
  useEffect(() => {
    const show = (event: Event) => {
      const context = ((event as CustomEvent<FeedbackContext | null>).detail ?? {}) as FeedbackContext
      if (!platform.collectFeedback) { setOpened({ context, attachments: null }); return }
      void platform.collectFeedback(context).then(
        (attachments) => setOpened({ context, attachments }),
        (error: unknown) => {
          log.error({ error }, 'collect feedback attachments failed')
          setOpened({ context, attachments: 'failed' })
        },
      )
    }
    window.addEventListener(UI_EVENTS.sessionpageOpenFeedback, show)
    return () => window.removeEventListener(UI_EVENTS.sessionpageOpenFeedback, show)
  }, [])
  return opened ? <FeedbackModal context={opened.context} attachments={opened.attachments} onClose={() => setOpened(null)} /> : null
}
