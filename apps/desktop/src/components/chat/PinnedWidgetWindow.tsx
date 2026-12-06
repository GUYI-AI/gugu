import { observer } from 'mobx-react-lite'
import { useCallback, useLayoutEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { parseWidgetMessage } from '@gugu/core/shared/ui/widgetModels'
import { GripVertical, Minus, Pin, X } from '@/lib/icons'
import { replica, useReplica, type Reading } from '../../lib/replica'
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
  const pins = useMemo(() => withRegistered(loaded, reading), [loaded, reading])
  const widgetId = windows.shown(chatId, pins)
  return widgetId ? <PinnedWindow key={widgetId} chatId={chatId} widgetId={widgetId} windows={windows} /> : null
})

/** The loaded pins, then the registry's. Until the registry answers (or when it cannot), the window has the loaded ones;
 * every pin's bubble still carries its own line to open it. */
function withRegistered(loaded: string[], reading: Reading<string[]>): string[] {
  switch (reading.state) {
    case 'value': return [...new Set([...loaded, ...reading.value])]
    case 'unknown':
    case 'error': return loaded
  }
}

const PinnedWindow = observer(function PinnedWindow({ chatId, widgetId, windows }: { chatId: string; widgetId: string; windows: WidgetPinWindows }) {
  const target = useMemo(() => ({ kind: 'widget' as const, widgetId }), [widgetId])
  const read = useMessageReference(target)
  const [element, setElement] = useState<HTMLElement | null>(null)
  const area = useSize(element?.parentElement ?? null)
  const { spot, drag } = useWindowSpot(chatId, windows, area, useSize(element))
  const reveal = useCallback(() => windows.fold(chatId, false), [windows, chatId])
  if (read !== undefined && !(read instanceof Error) && read.status !== 'readable') return null
  const title = read && !(read instanceof Error) ? (read.widget?.widget.text ?? '') : ''
  if (windows.folded.get(chatId) ?? (area !== null && area.width < NARROW)) {
    return <PinTag setElement={setElement} spot={spot} title={title} reveal={reveal} />
  }
  const place = {
    ...spot,
    width: area ? Math.min(WIDTH, area.width - 2 * PIN_MARGIN) : WIDTH,
    maxHeight: area ? area.height * MAX_HEIGHT_SHARE : undefined,
    visibility: area ? undefined : 'hidden' as const,
  }
  return <div ref={setElement} data-widget-pin-window={widgetId} className={`${shell} flex flex-col overflow-hidden`} style={place}>
    <TitleBar title={title} drag={drag} fold={() => windows.fold(chatId, true)} close={() => windows.close(widgetId)} />
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      {read instanceof Error ? <p role="alert">{messageForUser(read)}</p>
        : read?.widget ? <PinnedWindowSurface.Provider value={reveal}>
          <WidgetBubble message={read.message} slotMessageId={read.message.id} referenceWidget={read.widget} />
        </PinnedWindowSurface.Provider> : null}
    </div>
  </div>
})

/** The folded window: a tag in its corner, as opaque as the window itself. */
function PinTag({ setElement, spot, title, reveal }: { setElement: (node: HTMLElement | null) => void; spot: PinSpot; title: string; reveal: () => void }) {
  return <Button ref={setElement} variant="ghost" data-widget-pin-tag
    className={`${shell} !bg-[var(--bg-elevated)] min-h-8 max-w-60 gap-2 text-[var(--text-primary)] max-[719px]:min-h-8`}
    style={spot} onClick={reveal}>
    <Pin className="size-4 shrink-0" /><span className="truncate">{title}</span>
  </Button>
}

function TitleBar({ title, drag, fold, close }: { title: string; drag: (event: ReactPointerEvent<HTMLDivElement>) => void; fold: () => void; close: () => void }) {
  const { t } = useTranslation('messaging')
  return <div className="gg-focus-ring-ink flex h-8 shrink-0 cursor-grab touch-none items-center gap-1 pl-1 pr-1 text-[var(--text-primary)] active:cursor-grabbing" onPointerDown={drag}>
    <GripVertical className="size-4 shrink-0" />
    <span className="min-w-0 flex-1 truncate text-[length:var(--font-body)]">{title}</span>
    <IconButton size="sm" style={small} aria-label={t('message.widgetPin.fold')} title={t('message.widgetPin.fold')} onClick={fold}><Minus /></IconButton>
    <IconButton size="sm" style={small} aria-label={t('message.widgetPin.close')} title={t('message.widgetPin.close')} onClick={close}><X /></IconButton>
  </div>
}

type Size = { width: number; height: number }

/** Where the window sits: the chat's kept spot (or the corner), dragged by its title bar, always inside the area. */
function useWindowSpot(chatId: string, windows: WidgetPinWindows, area: Size | null, own: Size | null) {
  const [dragged, setDragged] = useState<PinSpot | null>(null)
  // A smaller window (or a narrower one) brings it back in.
  const clamp = (spot: PinSpot): PinSpot => !area || !own ? spot : {
    right: Math.max(0, Math.min(spot.right, area.width - own.width)),
    top: Math.max(0, Math.min(spot.top, area.height - own.height)),
  }
  const spot = clamp(dragged ?? windows.spots.get(chatId) ?? { right: PIN_MARGIN, top: PIN_MARGIN })
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return
    const start = { x: event.clientX, y: event.clientY }
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    let last = spot
    const move = (moved: PointerEvent) => setDragged(last = clamp({ right: spot.right - (moved.clientX - start.x), top: spot.top + (moved.clientY - start.y) }))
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
  return { spot, drag }
}

/** An element's size, followed as it changes. */
function useSize(node: HTMLElement | null): Size | null {
  const [size, setSize] = useState<Size | null>(null)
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
