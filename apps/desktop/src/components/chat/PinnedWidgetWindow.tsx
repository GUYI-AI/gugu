import { observer } from 'mobx-react-lite'
import { useCallback, useLayoutEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { parseWidgetMessage } from '@gugu/core/shared/ui/widgetModels'
import { GripVertical, Minus, Pin, X } from '@/lib/icons'
import { replica, useReplica } from '../../lib/replica'
import { pinnedWidgetIds } from '../../lib/widgetRegistry'
import { messageForUser } from '../../lib/userFacingError'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { WidgetBubble } from './WidgetBubble'
import { useMessageReference } from './useMessageReference'
import { PinnedWindowSurface } from './sentMessageSurface'
import { PIN_MARGIN, widgetPinWindowsOf, type PinSpot, type WidgetPinWindows } from './widgetPinWindows'

const pinnedWidgets = replica({
  name: 'pinnedWidgets',
  scope: 'account',
  read: (_owner: string, chatId: string) => pinnedWidgetIds(chatId),
  keep: 30 * 60_000,
})

const WIDTH = 400
/** Narrower conversation areas open a chat with its window folded into the tag. */
const NARROW = 560
const MAX_HEIGHT_SHARE = 0.6
const shell = 'absolute z-20 rounded-[var(--radius-document)] bg-[var(--bg-elevated)] shadow-[var(--shadow-lift)]'
/** The title bar's buttons: a 24 hit area around the small (16) icon. */
const small = { width: 24, height: 24 }

/**
 * @@@widget-pin - A chat's floating window of a pinned widget (desktop, owner 11-02 scheme A): top right of the
 * conversation area, draggable inside it, foldable into a tag, closable for oneself. It is one more slot of the widget,
 * the one that holds the live page while it is shown; the original bubble keeps a snapshot and a line that opens it here.
 */
export const PinnedWidgetWindow = observer(function PinnedWidgetWindow({ chatId }: { chatId: string }) {
  const { user } = useAuth()
  const { messages } = useChatStore('messages')
  const reading = useReplica(pinnedWidgets, [chatId])
  const windows = widgetPinWindowsOf(user?.id)
  // A pin sent while the chat is open is among the loaded messages first; older ones are the registry's.
  const loaded = useMemo(() => messages.flatMap(message => {
    const widget = message.chat_id === chatId && message.content_type === 'widget' && !message.retracted_at ? parseWidgetMessage(message.content) : null
    return widget?.pin ? [widget.wid ?? message.id] : []
  }).reverse(), [messages, chatId])
  const pins = useMemo(() => [...new Set([...loaded, ...(reading.state === 'value' ? reading.value : [])])], [loaded, reading])
  const widgetId = windows.shown(chatId, pins)
  return widgetId ? <PinnedWindow key={widgetId} chatId={chatId} widgetId={widgetId} windows={windows} /> : null
})

const PinnedWindow = observer(function PinnedWindow({ chatId, widgetId, windows }: { chatId: string; widgetId: string; windows: WidgetPinWindows }) {
  const { t } = useTranslation('messaging')
  const target = useMemo(() => ({ kind: 'widget' as const, widgetId }), [widgetId])
  const read = useMessageReference(target)
  const [element, setElement] = useState<HTMLElement | null>(null)
  const area = useSize(element?.parentElement ?? null)
  const own = useSize(element)
  const [dragged, setDragged] = useState<PinSpot | null>(null)
  const reveal = useCallback(() => windows.fold(chatId, false), [windows, chatId])
  if (read !== undefined && !(read instanceof Error) && read.status !== 'readable') return null
  const folded = windows.folded.get(chatId) ?? (area !== null && area.width < NARROW)
  const width = area ? Math.min(WIDTH, area.width - 2 * PIN_MARGIN) : WIDTH
  // The window stays inside the area: a smaller window (or a narrower one) brings it back in.
  const clamp = (spot: PinSpot): PinSpot => !area || !own ? spot : {
    right: Math.max(0, Math.min(spot.right, area.width - own.width)),
    top: Math.max(0, Math.min(spot.top, area.height - own.height)),
  }
  const spot = clamp(dragged ?? windows.spots.get(chatId) ?? { right: PIN_MARGIN, top: PIN_MARGIN })
  const title = read && !(read instanceof Error) && read.status === 'readable' ? (read.widget?.widget.text ?? '') : ''
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return
    const start = { x: event.clientX, y: event.clientY, spot }
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    let last = spot
    const move = (moved: PointerEvent) => setDragged(last = clamp({ right: start.spot.right - (moved.clientX - start.x), top: start.spot.top + (moved.clientY - start.y) }))
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      windows.place(chatId, last)
      setDragged(null)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }
  if (folded) {
    return <Button ref={setElement} variant="ghost" data-widget-pin-tag
      className={`${shell} min-h-8 max-w-60 gap-1.5 text-[var(--text-primary)] max-[719px]:min-h-8`}
      style={{ right: spot.right, top: spot.top }} onClick={reveal}>
      <Pin className="size-4 shrink-0" /><span className="truncate">{title}</span>
    </Button>
  }
  return <div ref={setElement} data-widget-pin-window={widgetId} className={`${shell} flex flex-col overflow-hidden`}
    style={{ right: spot.right, top: spot.top, width, visibility: area ? undefined : 'hidden' }}>
    <div className="gg-focus-ring-ink flex h-8 shrink-0 cursor-grab touch-none items-center gap-1 pl-1 pr-1 text-[var(--text-primary)] active:cursor-grabbing" onPointerDown={drag}>
      <GripVertical className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-[length:var(--font-body)]">{title}</span>
      <IconButton size="sm" style={small} aria-label={t('message.widgetPin.fold')} title={t('message.widgetPin.fold')} onClick={() => windows.fold(chatId, true)}><Minus /></IconButton>
      <IconButton size="sm" style={small} aria-label={t('message.widgetPin.close')} title={t('message.widgetPin.close')} onClick={() => windows.close(widgetId)}><X /></IconButton>
    </div>
    <div className="min-h-0 overflow-y-auto px-2 pb-2" style={{ maxHeight: area ? area.height * MAX_HEIGHT_SHARE : undefined }}>
      {read instanceof Error ? <p role="alert">{messageForUser(read)}</p>
        : read?.status === 'readable' && read.widget ? <PinnedWindowSurface.Provider value={reveal}>
          <WidgetBubble message={read.message} slotMessageId={read.message.id} referenceWidget={read.widget} />
        </PinnedWindowSurface.Provider> : null}
    </div>
  </div>
})

/** An element's size, followed as it changes. */
function useSize(node: HTMLElement | null): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    if (!node) return
    const measure = () => setSize(previous => previous?.width === node.clientWidth && previous.height === node.clientHeight ? previous : { width: node.clientWidth, height: node.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return size
}
