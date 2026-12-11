import { messageForUser } from '@/lib/userFacingError';
import './catalog'
import './product-tour.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS } from '@/lib/groupTour'
import { followLink } from '@/lib/guguLinks'
import { isImeComposing } from '@/lib/ime'
import { setComposerVerb } from '@/lib/composerVerbBridge'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { prepareProductTourTask, readProductTourTask, TOUR_GROUP_CREATED, TOUR_TASK_CANCELLED, TOUR_TASK_CREATED } from '@/lib/productTourTask'
import { findGroupBuildTarget, findGroupInsideTarget, groupTourTopicAvailability, productTourRoute } from './groupTourTargets'
import { useTranslation } from 'react-i18next'
import { rememberProductTourState, saveProductTourState, type ProductTourState, type TourStepId } from '../../lib/productTour'
import { rendererLogger } from '../../lib/log'
import { setTourOnScreen } from '../../lib/sidebarChatsBridge'
import { isSheetOpen } from '../ui/sheetStack'
import { TourBubble } from './TourBubble'
import { PAD, placed, useElementTarget, useTourTarget, type Target, type TourPlacement } from './tourTargets'

const log = rendererLogger('product-tour')
// The embedded composer uses another renderer bundle, so its menus may not share this module's back stack.
const POPUP_SURFACE = ':is([role="menu"], [role="dialog"], [role="alertdialog"], [data-slot="combobox-content"])[data-open]'
const OPEN_SURFACE = `${POPUP_SURFACE}:not(.product-tour-bubble, [hidden], [hidden] *, [inert] *)`
const YIELD_TO_POPUP = 'data-product-tour-yielding'

/** Keep the subscription's lifetime separate from the action it runs for the current step. */
function useLatestTourAction<T>(action: T) {
  const current = useRef(action)
  useLayoutEffect(() => { current.current = action }, [action])
  return current
}

function containsPopup(node: Node) {
  return node instanceof Element && (node.matches(POPUP_SURFACE) || node.querySelector(POPUP_SURFACE) !== null)
}

function changesPopup(mutation: MutationRecord) {
  return mutation.type === 'attributes' || [...mutation.addedNodes, ...mutation.removedNodes].some(containsPopup)
}

function watchPopupAboveTour(anchor: HTMLElement) {
  const { ownerDocument: doc } = anchor
  const root = doc.documentElement
  const update = () => {
    // A menu or sheet being taught is not a layer above the guide.
    const targetPopup = anchor.closest(OPEN_SURFACE)
    const blocked = [...doc.querySelectorAll(OPEN_SURFACE)].some(popup => popup !== targetPopup)
    root.toggleAttribute(YIELD_TO_POPUP, blocked)
  }
  const observer = new MutationObserver(records => { if (records.some(changesPopup)) update() })
  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-open', 'hidden', 'inert'] })
  update()
  return () => { observer.disconnect(); root.removeAttribute(YIELD_TO_POPUP) }
}

/** 四块围住 `box`(外扩 PAD)的遮罩。 */
function around(rect: DOMRect, pad = PAD) {
  const x = Math.max(0, rect.left - pad)
  const y = Math.max(0, rect.top - pad)
  const w = rect.width + pad * 2
  const h = rect.height + pad * 2
  return { x, y, w, h, pieces: [
    { left: 0, top: 0, right: 0, height: y },
    { left: 0, top: y + h, right: 0, bottom: 0 },
    { left: 0, top: y, width: x, height: h },
    { left: x + w, top: y, right: 0, height: h },
  ] as React.CSSProperties[] }
}

/**
 * 半透明遮罩挖空目标。遮罩接住点击(点了没反应,规范 2.2);挖空处不拦,目标照常能点。
 * `reach`:点击能落到的那一块比亮着的大(群引导在弹窗里那两步:亮的是群名框 / 底部按钮,整张弹窗照常能点),遮罩只画不拦,
 * 拦点击的是 `reach` 外面那一圈透明的。起群名时照亮整张弹窗，气泡仍用原来的锚点。
 */
export function Spotlight({ anchor, rect, reach, tight }: { anchor: HTMLElement; rect: DOMRect; reach?: DOMRect; tight?: boolean }) {
  useLayoutEffect(() => watchPopupAboveTour(anchor), [anchor])
  const lit = around(rect, tight ? 0 : PAD)
  const swallow = (event: React.SyntheticEvent) => { event.preventDefault(); event.stopPropagation() }
  const catcher = (style: React.CSSProperties, shade: boolean, key: number) => <div key={key} className={shade ? 'product-tour-shade' : 'product-tour-catcher'} style={style} onPointerDown={swallow} onClick={swallow} aria-hidden />
  return (
    <div className="product-tour-spotlight" data-testid="product-tour-spotlight">
      {reach
        ? <>
          {lit.pieces.map((style, at) => <div key={at} className="product-tour-shade product-tour-shade-passive" style={style} aria-hidden />)}
          {around(reach).pieces.map((style, at) => catcher(style, false, at))}
        </>
        : lit.pieces.map((style, at) => catcher(style, true, at))}
      <svg className="product-tour-ring" aria-hidden>
        <rect x={lit.x - 1} y={lit.y - 1} width={lit.w + 2} height={lit.h + 2} />
      </svg>
    </div>
  )
}

/**
 * 功能栏导览(规范 2、4.1 第 6 步):遮罩挖空目标 + 带箭头的卡片(TourBubble)+ 「n / N」+ 结束引导 / 上一步 / 下一步。
 * 走到哪一步、跳过还是走完都记在账号上;跳过以后不再自动弹出,只能从「帮助与导览」继续或重来(规范 4.3)。
 */
export function ProductTour({ userId, steps, start, chatId: initialChatId, topicAvailable: savedTopic, replay = false, standalone = false, onDone }: {
  userId: string
  steps: readonly TourStepId[]
  start: TourStepId
  chatId?: string
  topicAvailable?: boolean
  replay?: boolean
  /** The separate group guide must not update either copy of the full tour's progress. */
  standalone?: boolean
  onDone: (status: 'skipped' | 'done') => void
}) {
  const { t } = useTranslation('productTour')
  const [step, setStep] = useState(start)
  const [chatId, setChatId] = useState(initialChatId)
  // A group made during this run cannot have a topic. Decide its route before the first count is drawn.
  const [freshGroup] = useState(() => !initialChatId && GROUP_BUILD_STEPS.includes(start as never))
  const [numberFromGroup] = useState(() => standalone && Boolean(initialChatId))
  const [error, setError] = useState<string | null>(null)
  const saveTail = useRef(Promise.resolve())
  const card = useRef<HTMLDivElement>(null)
  const ended = useRef(false)
  const [closed, setClosed] = useState(false)
  const build = GROUP_BUILD_STEPS.includes(step as never)
  const taskPhase = step === 'agent' || step === 'task'
  const creating = build || taskPhase
  const taskCopy = t('group.inside.task.body')
  const topicAvailable = groupTourTopicAvailability(chatId, freshGroup, savedTopic)
  const route = productTourRoute(steps, topicAvailable, numberFromGroup)
  const omitTopic = topicAvailable === false
  useEffect(() => { if (initialChatId) followLink(conversationLink(initialChatId)) }, [initialChatId])
  const { target, rect } = useElementTarget(`${step}:${chatId ?? ''}`, () => build ? findGroupBuildTarget()
    : step === 'agent' || step === 'task' ? findGroupInsideTarget(step, chatId) : null)

  useEffect(() => {
    setTourOnScreen(true)
    return () => setTourOnScreen(false)
  }, [])
  // Preparing is scoped to this guide and this group. Merely reopening Help never touches a draft.
  useEffect(() => {
    if (closed || !taskPhase || !chatId) return
    return prepareProductTourTask({ chatId, prompt: taskCopy })
  }, [closed, taskPhase, chatId, taskCopy])

  const persist = (at: TourStepId, status: ProductTourState['status'], group = chatId) => {
    if (standalone) return
    const state: ProductTourState = { step: at, status, ...(group ? { chatId: group } : {}), ...(group && status !== 'done' && omitTopic ? { topicAvailable: false } : {}) }
    rememberProductTourState(state)
    saveTail.current = saveTail.current.catch(() => undefined).then(() => saveProductTourState(userId, state)).catch((cause) => {
      log.error({ error: String(cause) }, 'save product tour progress failed')
      setError(messageForUser(cause))
    })
  }
  const exit = (status: 'skipped' | 'done', at = step) => {
    if (ended.current) return
    ended.current = true
    if (chatId) readProductTourTask(chatId)?.clearPrefill?.()
    setClosed(true)
    persist(at, status)
    onDone(status)
  }
  const recordActivePosition = useLatestTourAction(() => persist(step, 'active'))
  useEffect(() => {
    // Persist one position per actual route change, not whenever the writer closure changes.
    if (!closed) recordActivePosition.current()
  }, [step, chatId, omitTopic, closed, recordActivePosition])
  useEffect(() => {
    if (!build || !target || !('step' in target)) return
    if (target.step !== step) setStep(target.step as TourStepId)
  }, [build, target, step])

  // Only the actual successful creation events move past the first five steps. A failed send emits none.
  useEffect(() => {
    let navigationFrame = 0
    const created = (event: Event) => {
      const group = (event as CustomEvent<{ chatId: string }>).detail.chatId
      if (build) { setChatId(group); setStep('agent') }
    }
    const sent = (event: Event) => {
      const group = (event as CustomEvent<{ chatId: string }>).detail.chatId
      if (step !== 'task' || group !== chatId) return
      // Let the existing create callback finish its navigation first; going back never interrupts the agent.
      cancelAnimationFrame(navigationFrame)
      navigationFrame = requestAnimationFrame(() => { if (!ended.current) { followLink(conversationLink(group)); setStep('mention') } })
    }
    const cancelled = (event: Event) => {
      if (step === 'task' && (event as CustomEvent<{ chatId: string }>).detail.chatId === chatId) setStep('agent')
    }
    window.addEventListener(TOUR_GROUP_CREATED, created)
    window.addEventListener(TOUR_TASK_CREATED, sent)
    window.addEventListener(TOUR_TASK_CANCELLED, cancelled)
    return () => {
      cancelAnimationFrame(navigationFrame)
      window.removeEventListener(TOUR_GROUP_CREATED, created)
      window.removeEventListener(TOUR_TASK_CREATED, sent)
      window.removeEventListener(TOUR_TASK_CANCELLED, cancelled)
    }
  }, [build, step, chatId])

  useEffect(() => {
    if (step !== 'agent') return
    const advance = () => { if (findGroupInsideTarget('task', chatId)) setStep('task') }
    const watch = new MutationObserver(advance)
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
    advance()
    return () => watch.disconnect()
  }, [step, chatId])
  useEffect(() => {
    if (step !== 'task' || !chatId || !replay) return
    let opened = false
    const open = () => {
      if (opened || findGroupInsideTarget('task', chatId)) return
      const entry = findGroupInsideTarget('agent', chatId)
      if (entry) { opened = true; entry.element.click() }
    }
    const watch = new MutationObserver(open)
    watch.observe(document.body, { childList: true, subtree: true })
    open()
    return () => watch.disconnect()
  }, [step, chatId, replay])
  const creationEscape = useLatestTourAction((event: KeyboardEvent) => {
    // A candidate picker or an open menu/sheet owns this Escape, not the guide behind it.
    if (event.key !== 'Escape' || isImeComposing(event) || isSheetOpen() || document.querySelector(OPEN_SURFACE)) return
    event.preventDefault()
    event.stopPropagation()
    exit('skipped')
  })
  useEffect(() => {
    if (!creating) return
    const key = (event: KeyboardEvent) => creationEscape.current(event)
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [creating, creationEscape])

  if (closed) return null
  if (!creating) {
    const rest = route.filter((at) => !GROUP_BUILD_STEPS.includes(at as never) && at !== 'agent' && at !== 'task')
    return <TourSteps steps={rest} start={step} useTarget={useRecognizeTarget} targetScope={chatId} testIdPrefix="product-tour"
      offset={route.length - rest.length} error={error}
      copy={(at) => tourCopy(t, at)} placement={tourPlacement} tightSpotlight={(at) => at === 'resizeSidebar'}
      onStep={(at) => persist(at, 'active')} onExit={(at, status) => exit(status, at)} />
  }
  if (!target || !rect) return null
  const reach = 'reach' in target ? target.reach as HTMLElement | null : undefined
  const reachRect = reach?.getBoundingClientRect()
  const spotlightRect = step === 'name' ? reachRect ?? rect : rect
  const copy = tourCopy(t, step)
  return <div key={step} className="contents">
    <Spotlight anchor={target.element} rect={spotlightRect} reach={reachRect} />
    <TourBubble anchor={target.element} anchorRect={target.getRect ? rect : undefined} {...placed(tourPlacement(step))}
      collisionPadding={12} positionerClassName="product-tour-positioner" popupRef={card}
      initialFocus={false} finalFocus={false} testId={`product-tour-step-${step}`} buttonTestIdPrefix="product-tour"
      current={route.indexOf(step) + 1} total={route.length} title={copy.title} body={copy.body} error={error}
      onSkip={() => exit('skipped')}
      onNext={replay && !build ? () => {
        if (step === 'agent') target.element.click()
        else {
          // The group is already on screen. Close only its creation surface; reopening the group would carry its draft.
          if (chatId) {
            readProductTourTask(chatId)?.clearPrefill?.()
            setComposerVerb(chatId, null)
          }
          setStep('mention')
        }
      } : undefined} />
  </div>
}

function tourCopy(t: ReturnType<typeof useTranslation<'productTour'>>['t'], step: TourStepId) {
  const prefix = GROUP_BUILD_STEPS.includes(step as never) ? 'group.build'
    : GROUP_INSIDE_STEPS.includes(step as never) ? 'group.inside' : 'steps'
  return { title: t(`${prefix}.${step}.title`), body: t(`${prefix}.${step}.body`) }
}

function tourPlacement(step: TourStepId): TourPlacement {
  if (step === 'members') return { side: 'top', align: 'end' }
  if (step === 'task' || step === 'mention') return { side: 'top', align: 'start' }
  if (step === 'topic') return { side: 'bottom', align: 'end' }
  if (step === 'details') return { side: 'bottom', align: 'center' }
  return { side: 'right', align: step === 'name' ? 'center' : 'start' }
}

function useRecognizeTarget(step: TourStepId, chatId?: string) {
  // Both hooks are always called; only one observes a real target for this step.
  const group = GROUP_INSIDE_STEPS.includes(step as never)
  const inside = useElementTarget(`${step}:${chatId ?? ''}`, () => group ? findGroupInsideTarget(step as never, chatId) : null, {
    // Navigation can need another render. Never skip the new group's input while its actual slot is arriving.
    pending: () => group && !!chatId && !document.querySelector(`[data-chat-slot="${CSS.escape(chatId)}"]`),
  })
  const sidebar = useTourTarget(group ? null : step as never)
  return group ? inside : sidebar
}

/**
 * 一段带遮罩的导览走 `steps`(功能栏导览,群引导的进群四步):目标由 `useTarget` 找,开始时找不到的那一步从路线和总数里拿掉。
 * 每换一步叫一次 `onStep`(开始那一刻也叫);跳过 / Esc、走完叫 `onExit`。
 */
export function TourSteps<S extends string>({ steps, start, useTarget, targetScope, copy, placement, tightSpotlight, testIdPrefix, offset = 0, error, onStep, onExit }: {
  steps: readonly S[]
  start: S
  /** A hook: the same function for the tour's whole life. */
  useTarget: (step: S, scope?: string) => { target: Target | null; rect: DOMRect | null; measured: boolean }
  targetScope?: string
  copy: (step: S) => { title: string; body: string }
  /** Where the card sits; default on the target's right, from its top. */
  placement?: (step: S) => TourPlacement
  tightSpotlight?: (step: S) => boolean
  /** `<prefix>-step-<step>`, `<prefix>-skip` / `-previous` / `-next`. */
  testIdPrefix: string
  offset?: number
  error?: string | null
  onStep: (step: S) => void
  onExit: (step: S, status: 'skipped' | 'done') => void
}) {
  const [tourSteps, setTourSteps] = useState(steps)
  const [index, setIndex] = useState(() => Math.max(0, steps.indexOf(start)))
  const [ended, setEnded] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const step = tourSteps[index]
  const { target, rect, measured } = useTarget(step, targetScope)
  const last = index === tourSteps.length - 1

  // 普通目标照常能点;之后键盘换步时,焦点回新卡片,不留在刚才的功能入口。
  const focusTarget = () => card.current?.querySelector<HTMLElement>('[data-primary]') ?? card.current
  const hasTarget = !!target
  useLayoutEffect(() => { if (hasTarget) focusTarget()?.focus({ preventScroll: true }) }, [step, hasTarget])

  const goTo = (next: number) => {
    setIndex(next)
    onStep(tourSteps[next])
  }
  const exit = (status: 'skipped' | 'done') => {
    setEnded(true)
    onExit(step, status)
  }
  const next = () => (last ? exit('done') : goTo(index + 1))
  const previous = () => { if (index > 0) goTo(index - 1) }

  useEffect(() => { onStep(step) }, []) // eslint-disable-line react-hooks/exhaustive-deps -- 开始那一刻记一次

  // Remove unavailable entries from the route/count instead of leaving an
  // invisible active step waiting for an impossible click.
  useEffect(() => {
    if (ended || !measured || target) return
    if (last) { exit('done'); return }
    const remaining = tourSteps.filter((_, at) => at !== index)
    setTourSteps(remaining)
    onStep(remaining[index])
  }, [ended, measured, target, last, tourSteps, index]) // eslint-disable-line react-hooks/exhaustive-deps -- Progress callbacks use this render's route; their identity must not restart a settled measurement.

  // 键盘(规范 2.2):Enter / → 下一步,← 上一步,Esc 跳过;Tab 只在卡片里转。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 高亮的设置入口照常可用。设置盖在非模态导览上方时,键盘由设置自己处理,导览停在原步骤。
      if (event.target instanceof Element && event.target.closest('[data-settings-modal-card]')) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); exit('skipped'); return }
      if (tightSpotlight?.(step) && event.target === target?.element && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return
      if (event.key === 'ArrowLeft') { event.preventDefault(); previous(); return }
      if (event.key === 'ArrowRight' || event.key === 'Enter') {
        if (event.key === 'Enter' && event.target instanceof HTMLButtonElement && card.current?.contains(event.target)) return
        event.preventDefault()
        next()
        return
      }
      if (event.key === 'Tab' && card.current) {
        const buttons = [...card.current.querySelectorAll<HTMLElement>('button:not([disabled])')]
        if (!buttons.length) return
        const at = buttons.indexOf(document.activeElement as HTMLElement)
        event.preventDefault()
        buttons[(at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  })

  if (ended || !target || !rect) return null
  const { title, body } = copy(step)
  return <>
    <Spotlight anchor={target.element} rect={rect} tight={tightSpotlight?.(step)} />
    <TourBubble
      anchor={target.element} {...placed(placement?.(step))} collisionPadding={12} positionerClassName="product-tour-positioner"
      popupRef={card} initialFocus={focusTarget}
      testId={`${testIdPrefix}-step-${step}`} buttonTestIdPrefix={testIdPrefix}
      current={offset + index + 1} total={offset + tourSteps.length} title={title} body={body} error={error}
      onSkip={() => exit('skipped')} onPrevious={index > 0 ? previous : undefined} onNext={next}
    />
  </>
}
