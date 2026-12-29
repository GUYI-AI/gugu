import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { memo, useCallback, useContext, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { holdAnimations } from '@gugu/session-shared/animation-visibility'
import { ActiveChatArea } from '@/components/ActiveChatArea'
import { closeTopicOnto } from '@/hooks/useTopicSurface'
import { topicsOfChat } from '@/hooks/useTopics'
import { useMobxReading } from '@/lib/mobxReadable'
import { agentConversationOf, useOwnedAgentEntries } from '@/lib/ownedAgentConversation'
import { SurfaceShown } from '@/lib/retainedSurface'
import { useActiveChatIdentity, useChatStoreSelect } from '@/store/chatContext'
import { focusedChatTab } from '@renderer/features/chats/chat-tabs/chat-layouts'
import { PhoneBackLayerContext, type PhoneBackLayer } from '../phoneBackLayer'
import { usePhoneDrawerDrag } from '../usePhoneDrawerDrag'
import { PhoneViewportContext } from '../usePhoneViewport'
import { PhoneTopicHeadDragContext, type PhoneTopicHeadDrag } from './phoneTopicHeadDrag'
import './room-composer-catalog'
import './phone-topic-drawer.css'

/** Pulled this far down by its head, the topic closes. */
const PULL_CLOSE = 96
/** The chat behind is whole again when the drawer is this much of its height down. */
const BEHIND_WHOLE_AT = 0.65

// Two whole conversations are mounted here: only what one of them reads draws it again.
const ChatPanel = memo(ActiveChatArea)

type PanelProps = Omit<ComponentProps<typeof ActiveChatArea>, 'chatId' | 'mobile' | 'covered' | 'navigationTarget' | 'away'>

/**
 * @@@phone-topic-drawer - On a phone a topic is a drawer over the conversation it came from (a group, or a private chat),
 * not another page: that conversation stays mounted under it where it was being read, drawn back a little, and shows
 * above the drawer. ✕, a pull on the drawer's head and a press above it all go back to that conversation. Opened from
 * elsewhere (the chat list, a notification) the topic comes in with the page, its drawer already up, and the conversation
 * under it is mounted right after. `onScreen`: this page is what the phone shows, nothing over it.
 */
export function PhoneChatLayers({ chatId, onScreen, onBack, ...panel }: PanelProps & { chatId: string | null; onScreen: boolean }) {
  const { base, topic } = usePhoneChatLayers(chatId), backCloses = useOpensHere(base)
  const open = topic !== null
  // @@@covered-after - the one that goes under learns it once the drawer has begun to move: told in the same frame, a whole
  // conversation is drawn again before anything on the screen answers the tap.
  const opened = useDeferredValue(open)
  const covers = open && opened, covered = !open && !opened
  const [seen, setSeen] = useState({ base, topic, onScreen, rises: false, leaving: null as string | null })
  let now = seen
  if (seen.base !== base || seen.topic !== topic || seen.onScreen !== onScreen) {
    // The same conversation stays on the screen: the drawer moves over it. Anything else is another page.
    const stays = base !== null && seen.base === base && seen.onScreen && onScreen
    now = { base, topic, onScreen, rises: stays && !seen.topic, leaving: stays && !topic ? seen.topic : null }
    setSeen(now)
  }
  const gone = useCallback(() => setSeen((last) => last.leaving ? { ...last, leaving: null } : last), [])
  const close = useCallback(() => {
    if (!base) onBack?.()
    else if (topic) closeTopicOnto(base, topic)
  }, [base, topic, onBack])
  // A topic opened from elsewhere is drawn first, the conversation under it after.
  const later = useDeferredValue(base)
  const behind = topic === null || later === base ? base : null
  const drawn = topic ?? now.leaving
  const pageOver = useMobxReading(() => topic !== null && ['panel', 'info'].includes(focusedChatTab(topic)?.kind ?? ''), [topic])
  return <TopicStack chatId={chatId} open={open} covers={covers} covered={covered} rises={now.rises} leaving={now.leaving !== null} onGone={gone} onClose={close} closesInPlace={base !== null} backCloses={backCloses} stageShown={onScreen && !pageOver}
    base={open && behind === null ? null : <ChatPanel {...panel} mobile chatId={behind} covered={covers} navigationTarget={!covers} onBack={onBack} />}>
    {drawn && <ChatPanel {...panel} mobile chatId={drawn} covered={covered} navigationTarget={!covered} onBack={close} />}
  </TopicStack>
}

/** This listed conversation is opened here. One is not: a private chat with an agent of mine, which is that agent's own page. */
function useOpensHere(chatId: string | null): boolean {
  useOwnedAgentEntries()
  return useChatStoreSelect((store) => {
    const chat = store.chats.find((row) => row.id === chatId)
    return chat !== undefined && agentConversationOf(chat.kind, chat.peer_user_id) === null
  })
}

/** The conversation at the bottom of the page, and the topic in the drawer over it. */
function usePhoneChatLayers(chatId: string | null): { base: string | null; topic: string | null } {
  const chat = useActiveChatIdentity()
  const under = useRef<string | null>(null)
  let source: string | null | undefined
  if (chat?.id === chatId) source = chat?.kind === 'topic' ? chat.source_chat_id ?? null : undefined
  // A topic I have no seat in is not in the chat list, and its own row may still be on its way: the conversation it was
  // opened from lists it.
  else if (chatId && under.current && topicsOfChat.peekValue(under.current)?.some((topic) => topic.chat_id === chatId)) source = under.current
  const listed = useChatStoreSelect((store) => !!source && store.chats.some((row) => row.id === source))
  const base = source === undefined ? chatId : listed ? source : null
  useLayoutEffect(() => { under.current = base })
  return { base, topic: source === undefined ? null : chatId }
}

/**
 * @@@behind-the-keyboard - the keyboard is the topic's. The conversation behind is laid out for the page without it: as tall
 * (`keyboard`: what it would lose), and with its own keys in place. Made shorter and tall again, a list read near its end
 * lands on its end, and the reader comes back to another place.
 */
function useViewportBehind(under: boolean) {
  const viewport = useContext(PhoneViewportContext)
  const keyboard = Math.max(0, Math.round(window.innerHeight - (viewport?.viewportHeight ?? window.innerHeight)))
  const withoutKeyboard = useRef(viewport)
  if (!keyboard && viewport?.keyboardVisible !== true) withoutKeyboard.current = viewport
  return under ? { viewport: withoutKeyboard.current, keyboard } : { viewport, keyboard: 0 }
}

/** Runs `done` when the move `box` has begun is over (at once when it has begun none), unless stopped first. It looks in the
 * next frame: asked at once, the browser works the styles out for the answer alone. */
function afterMove(box: HTMLElement | null, done: () => void) {
  let stopped = false
  const look = requestAnimationFrame(() => {
    void Promise.allSettled((box?.getAnimations() ?? []).map((move) => move.finished)).then(() => { if (!stopped) done() })
  })
  return () => { stopped = true; cancelAnimationFrame(look) }
}

/**
 * @@@covered-without-inert - the conversation under a topic at rest is out of reach: the drawer and the strip above it take
 * the presses (the shade does where a move leaves it bare), screen readers pass it by, it keeps no focus, and what loops in
 * it stands still. `inert` says all that in one word, but the browser then styles the whole conversation again, and again
 * when it is taken off. So it is said only once something does get into it (a Tab, mostly), and the focus goes back to where
 * it was. Who looks for what is in reach reads `data-covered-page` as it reads `inert`.
 */
function coverConversation(box: HTMLElement, conversation: HTMLElement) {
  const keepOut = ({ target, relatedTarget: last }: FocusEvent) => {
    box.inert = true
    if (last instanceof HTMLElement && !box.contains(last)) last.focus({ preventScroll: true })
    else (target as HTMLElement).blur()
  }
  const active = box.ownerDocument.activeElement
  if (box.contains(active)) (active as HTMLElement).blur()
  box.setAttribute('aria-hidden', 'true')
  box.setAttribute('data-covered-page', '')
  holdAnimations(conversation, true)
  box.addEventListener('focusin', keepOut)
  return () => {
    box.removeAttribute('aria-hidden')
    box.removeAttribute('data-covered-page')
    holdAnimations(conversation, false)
    box.removeEventListener('focusin', keepOut)
    if (box.inert) box.inert = false
  }
}

/** Runs `done` once the frame being made is out: what it starts moving is then on its way, whatever `done` keeps the page busy
 * with. */
function afterFrame(done: () => void) {
  let out: ReturnType<typeof setTimeout> | undefined
  const frame = requestAnimationFrame(() => { out = setTimeout(done) })
  return () => { cancelAnimationFrame(frame); clearTimeout(out) }
}

/** What `follow` writes on the boxes it moves. */
const PULLED = ['scale', 'translate', 'opacity']

function TopicStack({ chatId, open, covers, covered, rises, leaving, onGone, onClose, closesInPlace, backCloses, stageShown, base, children }: {
  chatId: string | null; open: boolean
  /** The conversation behind is out of reach; so is the topic, on its way down (@@@covered-after). */
  covers: boolean; covered: boolean
  rises: boolean; leaving: boolean; onGone: () => void; onClose: () => void
  /** The conversation behind is there to close onto; without it, closing leaves the page. */
  closesInPlace: boolean
  /** And closing shows it, so back does that first. */
  backCloses: boolean
  stageShown: boolean; base: ReactNode; children: ReactNode
}) {
  const { t } = useTranslation('mobileRoomControls')
  const { viewport, keyboard } = useViewportBehind(open || leaving)
  const stack = useRef<HTMLDivElement>(null), behind = useRef<HTMLDivElement>(null), behindPage = useRef<HTMLDivElement>(null), conversation = useRef<HTMLDivElement>(null)
  const cornerStart = useRef<HTMLDivElement>(null), cornerEnd = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null), gap = useRef<HTMLButtonElement>(null), drawer = useRef<HTMLElement>(null)
  // Written on the boxes that move, ❌ a variable on the stack: it would restyle both conversations at every step.
  const follow = useCallback((dy: number | null, height: number) => {
    stack.current?.toggleAttribute('data-pulling', drawer.current?.hasAttribute('data-dragging') ?? false)
    if (dy === null) {
      for (const box of [behind, behindPage, cornerStart, cornerEnd, shade, gap]) for (const property of PULLED) box.current?.style.removeProperty(property)
      return
    }
    const whole = Math.max(0, Math.min(1, dy / (height * BEHIND_WHOLE_AT)))
    behind.current!.style.scale = `calc(var(--phone-topic-behind-scale) + (1 - var(--phone-topic-behind-scale)) * ${whole})`
    for (const corner of [cornerStart, cornerEnd]) corner.current!.style.scale = String(1 - whole)
    behindPage.current!.style.translate = `0 calc(var(--phone-topic-behind-drop) * ${1 - whole})`
    for (const box of [shade, gap]) box.current!.style.opacity = String(1 - whole)
  }, [])
  const settle = useCallback(() => { drawer.current?.style.removeProperty('translate'); follow(null, 0) }, [follow])
  // Let go to close, it goes down from there; the page is another conversation's after its first step (a whole one is drawn
  // again: in the same frame, the drawer would stand still under the finger that let it go).
  const stopClose = useRef<() => void>(undefined)
  const leave = useCallback(() => {
    if (!closesInPlace) { settle(); onClose(); return }
    stopClose.current?.()
    stopClose.current = afterFrame(onClose)
  }, [closesInPlace, settle, onClose])
  // Another chat (a notification), or a page over this one, came before that step: the close was not of it. A topic has the
  // drawer back up.
  useLayoutEffect(() => {
    if (open) settle()
    return () => stopClose.current?.()
  }, [chatId, open, stageShown, settle])
  const drag = usePhoneDrawerDrag({ drawer, follow, onClose: leave, closeAt: PULL_CLOSE, stretch: 0.14 })
  const dragHandlers = useRef(drag)
  dragHandlers.current = drag
  const headDrag = useMemo<PhoneTopicHeadDrag>(() => ({
    onPointerDown: (event) => dragHandlers.current.head.onPointerDown(event),
    onClickCapture: (event) => dragHandlers.current.head.onClickCapture(event),
  }), [])
  const back = useMemo<PhoneBackLayer>(() => ({
    follow: (dx) => dragHandlers.current.back.follow(dx),
    close: () => dragHandlers.current.back.close(),
  }), [])
  // Back goes down to the conversation behind, as ✕ does; with none to show there it leaves the page (@@@phone-back-layer).
  const backOver = useContext(PhoneBackLayerContext)
  useLayoutEffect(() => {
    if (!backOver || !open || !backCloses) return
    backOver.current = back
    return () => { backOver.current = null }
  }, [backOver, open, backCloses, back])

  // The drawer rises from below the page; or it is simply there, with the page, and nothing moves. What the attribute says
  // is nothing to the styles: it is another one for another page, so React writes it again after it was taken off here.
  const from = leaving ? undefined : open && rises ? 'data-below' : 'data-still'
  useLayoutEffect(() => {
    const box = stack.current!
    if (leaving) return afterMove(drawer.current, onGone)
    settle()
    // Where it starts from has been drawn with the page (`from`); now it goes.
    box.getBoundingClientRect()
    if (from) box.removeAttribute(from)
  }, [from, open, leaving, onGone, settle])

  useLayoutEffect(() => {
    if (!open) return
    const box = behind.current!, held = conversation.current!, topic = drawer.current!
    let uncover: (() => void) | undefined
    topic.setAttribute('data-rising', '')
    const stop = afterMove(topic, () => { topic.removeAttribute('data-rising'); uncover = coverConversation(box, held) })
    return () => { stop(); uncover?.() }
  }, [open])

  // The status bar is the shell's, above this page: behind a topic it is the stage too.
  useLayoutEffect(() => {
    const shell = stack.current!.closest('[data-phone-shell]')
    shell?.toggleAttribute('data-phone-topic-stage', open && stageShown)
    return () => shell?.removeAttribute('data-phone-topic-stage')
  }, [open, stageShown])

  return <div ref={stack} className="gg-phone-chat-stack" data-topic={open ? 'up' : leaving ? 'down' : undefined} {...(from && { [from]: open ? 'topic' : 'chat' })}>
    <div ref={behind} className="gg-phone-topic-behind" style={keyboard ? { marginBlockEnd: -keyboard } : undefined}>
      <div ref={behindPage} className="gg-phone-topic-behind-page">
        {/* Its own loops are held while it is covered; the page around it still moves with the drawer. */}
        <div ref={conversation} className="contents"><PhoneViewportContext.Provider value={viewport}><SurfaceShown shown={!covers}>{base}</SurfaceShown></PhoneViewportContext.Provider></div>
      </div>
      <div ref={shade} className="gg-phone-topic-behind-shade" aria-hidden="true" />
      <div ref={cornerStart} className="gg-phone-topic-behind-corner" aria-hidden="true" />
      <div ref={cornerEnd} className="gg-phone-topic-behind-corner" aria-hidden="true" />
    </div>
    {/* Always here: a box that comes after the conversation and goes again makes it the last child no longer, then once
        more, and each time the browser works out the style of everything in it. */}
    <div className="gg-phone-topic-over">{children && <>
      <ButtonPrimitive ref={gap} type="button" className="gg-phone-topic-gap" data-testid="phone-topic-gap" aria-label={t('backToSource')} onClick={onClose} />
      <section ref={drawer} className="gg-phone-topic-drawer" data-testid="phone-topic-drawer" inert={!open}
        onTransitionEnd={(event) => { if (open && event.target === event.currentTarget && event.currentTarget.style.translate) settle() }}>
        <PhoneTopicHeadDragContext.Provider value={headDrag}><SurfaceShown shown={!covered}>{children}</SurfaceShown></PhoneTopicHeadDragContext.Provider>
      </section>
    </>}</div>
  </div>
}
