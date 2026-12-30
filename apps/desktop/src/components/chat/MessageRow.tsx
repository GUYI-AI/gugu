import { useEffect, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { locateFindRange, paintFindHighlight } from '@gugu/session-chat-ui/find-highlight'
import { afterPaint } from '@/lib/afterPaint'
import { takeFlashWords } from '@/lib/sourceMessageReveal'
import { AvatarTrackContext, ROW_BODY_ATTR } from './avatarTrack'

type MessageRowProps = {
  messageId: string
  children: ReactNode
  /** Flashing (msg-src-flash): it was gone to. Words a search asked for are marked inside it and fade with the flash. */
  flash?: boolean
  style?: CSSProperties
  parked?: boolean
}

// The gutter ref runs once its body is in the DOM. Insert the portal host before the body so
// the avatar precedes the message in focus order and is never clipped by content-visibility.
function mountTrack(gutter: HTMLDivElement) {
  const track = gutter.ownerDocument.createElement('div')
  track.dataset.avatarTrack = ''
  track.className = 'pointer-events-none absolute z-[1] flex select-none flex-col justify-end'
  gutter.closest(`[${ROW_BODY_ATTR}]`)!.before(track)
  return track
}

/** One message's row element. Its aria-posinset and aria-setsize are written by the list, which knows when they change. */
export function MessageRow({ messageId, children, flash = false, parked = false, style }: MessageRowProps) {
  const ownRef = useRef<HTMLDivElement | null>(null)
  // @@@chat-offscreen-rows 行先按真实内容排一次、画出来,浏览器记下它的真实大小(contain-intrinsic-size:auto),之后才允许
  // 被跳过(data-laid-out → 行身 content-visibility:auto)。一上来就可跳过的话,挂在屏幕外的行从没排过,只有占位高度,
  // 落点 / 恢复阅读位置那一帧会按占位排、下一帧再跳回真实位置。
  useEffect(() => {
    const laidOut = afterPaint(() => ownRef.current?.setAttribute('data-laid-out', ''))
    laidOut.schedule()
    return laidOut.cancel
  }, [])
  useEffect(() => {
    const row = ownRef.current, words = flash ? takeFlashWords(messageId) : null
    if (!row || !words) return
    const owner = {}
    paintFindHighlight(document, owner, locateFindRange(row, words, 0), 'gugu-search-hit')
    return () => paintFindHighlight(document, owner, null, 'gugu-search-hit')
  }, [flash, messageId])
  return (
    <div ref={ownRef} data-parked-message={parked || undefined} role={parked ? undefined : 'listitem'} data-msg-id={parked ? undefined : messageId} className={flash ? 'gg-msg-row msg-src-flash' : 'gg-msg-row'} style={style}>
      {/* Contain the date divider's margins so the row's box (flow-list anchoring) covers the whole
          row when an older page changes which message owns that divider. */}
      <div {...{ [ROW_BODY_ATTR]: '' }} className="flow-root">
        <AvatarTrackContext.Provider value={mountTrack}>{children}</AvatarTrackContext.Provider>
      </div>
    </div>
  )
}
