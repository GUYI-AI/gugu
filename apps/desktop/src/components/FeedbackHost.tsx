import { useCapability } from '@/lib/installationCapabilities'
import { useEffect, useState } from 'react'
import { afterPaint } from '../lib/afterPaint'
import { rendererLogger } from '../lib/log'
import { UI_EVENTS } from '../lib/uiEvents'
import { platform } from '../platform'
import { FeedbackModal } from './FeedbackModal'
import type { FeedbackAttachments, FeedbackContext } from '../../shared/feedback-attachments'

type Opened = { context: FeedbackContext; attachments: FeedbackAttachments | 'failed' | null }

const log = rendererLogger('feedback')

const painted = () => new Promise<void>((resolve) => afterPaint(resolve).schedule())
/**
 * Every entry closes what it was clicked in (the avatar menu, a title bar menu, the settings dialog) in the same click
 * that opens the form. Resolves once that close is on screen, exit animations included, so the window screenshot shows
 * the window rather than the menu that was just dismissed. Only animations that end with time are waited for: running
 * at a non-zero rate on the document clock with a finite end. Not endless ones (spinners), not scroll-driven ones (the
 * chat's top fade, which end only when their scroller does), and not held ones: holdAnimations
 * (packages/session-shared/src/animation-visibility.ts) stops every running animation of a parked session page or a
 * hidden window at playback rate 0 until it shows again, so waiting on those never ended and the form never opened.
 */
async function entryDismissed(): Promise<void> {
  await painted()
  const ending = document.getAnimations().filter((animation) => animation.timeline === document.timeline
    && animation.playState === 'running' && animation.playbackRate !== 0
    && animation.effect?.getComputedTiming().endTime !== Infinity)
  await Promise.all(ending.map((animation) => animation.finished.catch(() => undefined)))
  await painted()
}

/**
 * Every feedback entry (an error turn, the avatar menu, settings, the session menus) opens this one form, on desktop
 * and mobile alike. The attachments are gathered before the form draws and after the entry's menu has closed, so the
 * window screenshot shows what the person saw rather than the form or the menu.
 */
export function FeedbackHost() {
  const feedback = useCapability('feedback')
  const [opened, setOpened] = useState<Opened | null>(null)
  useEffect(() => {
    if (!feedback) return
    const show = (event: Event) => {
      const context = ((event as CustomEvent<FeedbackContext | null>).detail ?? {}) as FeedbackContext
      const collect = platform.collectFeedback
      if (!collect) { setOpened({ context, attachments: null }); return }
      void entryDismissed().then(() => collect(context)).then(
        (attachments) => setOpened({ context, attachments }),
        (error: unknown) => {
          log.error({ error }, 'collect feedback attachments failed')
          setOpened({ context, attachments: 'failed' })
        },
      )
    }
    window.addEventListener(UI_EVENTS.sessionpageOpenFeedback, show)
    return () => window.removeEventListener(UI_EVENTS.sessionpageOpenFeedback, show)
  }, [feedback])
  return feedback && opened ? <FeedbackModal context={opened.context} attachments={opened.attachments} onClose={() => setOpened(null)} /> : null
}
