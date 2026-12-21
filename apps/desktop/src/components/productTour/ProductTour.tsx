import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { messageForUser } from '@/lib/userFacingError';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GROUP_BUILD_STEPS } from '@/lib/groupTour'
import { followLink } from '@/lib/guguLinks'
import { isImeComposing } from '@/lib/ime'
import { conversationLink } from '@gugu/core/shared/ui/guguLink'
import { readComposerVerb } from '@/lib/composerVerbBridge'
import { requestGroupAgentCreation } from '@/lib/uiEvents'
import { prepareProductTourTask, readProductTourTask, TOUR_GROUP_CREATED, TOUR_TASK_CANCELLED, TOUR_TASK_CREATED, useProductTourCreation, useProductTourRun, type TourCreation, type TourLaunch, type TourResult } from '@/lib/productTourTask'
import { findGroupBuildTarget, findGroupInsideTarget, findGroupResultTarget } from './groupTourTargets'
import { useTranslation } from 'react-i18next'
import { FIRST_AGENT_STEPS, INTERFACE_TOUR_STEPS, interfaceTourStep, rememberProductTourState, saveProductTourState, type ProductTourState, type TourStepId } from '../../lib/productTour'
import { rendererLogger } from '../../lib/log'
import { useStepTracker } from '@/lib/diagnostics/useProductEvents'
import { setTourOnScreen } from '../../lib/sidebarChatsBridge'
import { isSheetOpen } from '../ui/sheetStack'
import { TourBubble } from './TourBubble'
import { useInterfaceTourDrag } from './useInterfaceTourDrag'
import { findInterfaceTourTarget, PAD, placed, useElementTarget, visible, type TourPlacement } from './tourTargets'

const log = rendererLogger('product-tour')
// The embedded composer uses another renderer bundle, so its menus may not share this module's back stack.
const POPUP_SURFACE = ':is([role="menu"], [role="dialog"], [role="alertdialog"], [data-slot="combobox-content"], [role="listbox"][data-slot="composer-menu"])[data-open]'
const OPEN_SURFACE = `${POPUP_SURFACE}:not(.product-tour-bubble, [hidden], [hidden] *, [inert] *)`
const YIELD_TO_POPUP = 'data-product-tour-yielding'
const popupOwnsEscape = (event: KeyboardEvent) => isImeComposing(event) || isSheetOpen() || document.querySelector(OPEN_SURFACE)
const TEXT_FIELD = 'input,textarea,[contenteditable]:not([contenteditable="false"])'
const pressedIn = (event: KeyboardEvent, selector: string) => event.target instanceof Element && event.target.closest(selector) !== null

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
function Spotlight({ anchor, rect, reach, ringOnly }: { anchor: HTMLElement; rect: DOMRect; reach?: DOMRect; ringOnly?: boolean }) {
  useLayoutEffect(() => watchPopupAboveTour(anchor), [anchor])
  const lit = around(rect)
  const swallow = (event: React.SyntheticEvent) => { event.preventDefault(); event.stopPropagation() }
  const catcher = (style: React.CSSProperties, shade: boolean, key: number) => <div key={key} className={shade ? 'product-tour-shade' : 'product-tour-catcher'} style={style} onPointerDown={swallow} onClick={swallow} aria-hidden />
  return (
    <div className="product-tour-spotlight" data-testid="product-tour-spotlight">
      {ringOnly ? null : reach
        ? <>
          {lit.pieces.map((style, at) => <div key={at} className="product-tour-shade product-tour-shade-passive" style={style} aria-hidden />)}
          {around(reach).pieces.map((style, at) => catcher(style, false, at))}
        </>
        : lit.pieces.map((style, at) => catcher(style, true, at))}
      <svg className="product-tour-ring" aria-hidden>
        <rect x={lit.x + 1} y={lit.y + 1} width={lit.w - 2} height={lit.h - 2} />
      </svg>
    </div>
  )
}

/**
 * 功能栏导览(规范 2、4.1 第 6 步):遮罩挖空目标 + 带箭头的卡片(TourBubble)+ 「n / N」+ 结束引导 / 上一步 / 下一步。
 * 走到哪一步、跳过还是走完都记在账号上;跳过以后不再自动弹出,只能从「帮助与导览」继续或重来(规范 4.3)。
 */
export function ProductTour({ userId, steps, start, chatId: initialChatId, launch: initialLaunch, replay = false, standalone = false, onDone }: {
  userId: string
  steps: readonly TourStepId[]
  start: TourStepId
  chatId?: string
  launch?: TourLaunch
  replay?: boolean
  /** The separate group guide must not update either copy of the full tour's progress. */
  standalone?: boolean
  onDone: (status: 'skipped' | 'done', successful?: boolean) => void
}) {
  const { t } = useTranslation('productTour')
  const [position, setStep] = useState(start)
  const firstAgent = steps.includes('working')
  const [chatId, setChatId] = useState(initialChatId)
  const [error, setError] = useState<string | null>(null)
  const saveTail = useRef(Promise.resolve())
  const ended = useRef(false)
  const successful = useRef(false)
  const [closed, setClosed] = useState(false)
  const { launch, result } = useProductTourRun(firstAgent ? chatId : undefined) ?? {}
  const targetLaunch = launch ?? initialLaunch
  const { step, build, afterSend, creating, preparing } = guidePosition(position, launch, result !== undefined, firstAgent)
  const stepTracker = useStepTracker(standalone ? 'group_tour' : replay ? 'tour_replay' : 'first_tour', closed ? null : step)
  const interfaceStep = interfaceTourStep(step)
  const taskCopy = useLatestTourAction(t('group.inside.task.body'))
  const route = standalone && initialChatId ? steps.filter((at) => !GROUP_BUILD_STEPS.includes(at as never)) : steps
  useEffect(() => { if (initialChatId) followLink(conversationLink(initialChatId)) }, [initialChatId])
  const creation = useProductTourCreation(firstAgent && step === 'task' ? chatId : undefined)
  const { target, rect, measured, reachRect } = useElementTarget(tourTargetKey(step, chatId, targetLaunch, result, creation), () =>
    readTourTarget(step, build, afterSend, chatId, targetLaunch, result, creation?.sending))


  useEffect(() => {
    setTourOnScreen(true)
    document.documentElement.setAttribute('data-product-tour-active', '')
    return () => { setTourOnScreen(false); document.documentElement.removeAttribute('data-product-tour-active') }
  }, [])
  // Preparing is scoped to this guide and this group. Merely reopening Help never touches a draft.
  useEffect(() => {
    if (closed || !preparing || !chatId) return
    return prepareProductTourTask({ chatId, prompt: taskCopy.current, ...(initialLaunch ? { run: { launch: initialLaunch } } : {}) })
  }, [closed, preparing, chatId, taskCopy, initialLaunch])
  useEffect(() => {
    if (firstAgent && position === 'task' && chatId && !launch && !initialLaunch && !readComposerVerb(chatId)) requestGroupAgentCreation(chatId)
  }, [firstAgent, position, chatId, launch, initialLaunch])

  const persist = (at: TourStepId, status: ProductTourState['status'], group = chatId) => {
    if (standalone) return
    const state: ProductTourState = { step: launch && !interfaceTourStep(at) ? 'task' : at, status, ...(launch ? { launch } : {}), ...(group ? { chatId: group } : {}) }
    rememberProductTourState(state)
    saveTail.current = saveTail.current.catch(() => undefined).then(() => saveProductTourState(userId, state)).catch((cause) => {
      log.error({ error: String(cause) }, 'save product tour progress failed')
      setError(messageForUser(cause))
    })
  }
  const exit = (status: 'skipped' | 'done', at = step) => {
    if (ended.current) return
    ended.current = true
    stepTracker.end(status === 'done' ? 'completed' : 'skipped')
    if (chatId) readProductTourTask(chatId)?.clearPrefill?.()
    setClosed(true)
    persist(at, status)
    if (firstAgent && status === 'done') onDone(status, successful.current)
    else onDone(status)
  }
  const recordActivePosition = useLatestTourAction(() => persist(step, 'active'))
  useEffect(() => {
    // Persist one position per actual route change, not whenever the writer closure changes.
    if (!closed) recordActivePosition.current()
  }, [step, chatId, launch, closed, recordActivePosition])
  useEffect(() => {
    if (!build || !target || !('step' in target)) return
    if (target.step !== step) setStep(target.step as TourStepId)
  }, [build, target, step])

  const skipCreation = useLatestTourAction(() => exit('skipped'))
  // Only the actual successful creation events move past the first five steps. A failed send emits none.
  useEffect(() => {
    let navigationFrame = 0
    const created = (event: Event) => {
      const group = (event as CustomEvent<{ chatId: string }>).detail.chatId
      if (build) { setChatId(group); setStep(firstAgent ? 'task' : 'agent') }
    }
    const sent = (event: Event) => {
      const { chatId: group, launch } = (event as CustomEvent<{ chatId: string; launch?: TourLaunch }>).detail
      if (step !== 'task' || group !== chatId) return
      if (firstAgent) { if (!launch) skipCreation.current(); return }
      // Let the existing create callback finish its navigation first; going back never interrupts the agent.
      cancelAnimationFrame(navigationFrame)
      navigationFrame = requestAnimationFrame(() => { if (!ended.current) { followLink(conversationLink(group)); setStep('details') } })
    }
    const cancelled = (event: Event) => {
      if (step === 'task' && (event as CustomEvent<{ chatId: string }>).detail.chatId === chatId) {
        if (firstAgent) skipCreation.current()
        else setStep('agent')
      }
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
  }, [build, step, chatId, firstAgent, skipCreation])

  // This recognition route belongs to the separate Help group guide, not the first-agent flow.
  useEffect(() => {
    if (firstAgent || (step !== 'agent' && !(step === 'task' && chatId && replay))) return
    let opened = false
    const sync = () => {
      const composer = findGroupInsideTarget('task', chatId)
      if (step === 'agent') { if (composer) setStep('task'); return }
      if (opened || composer) return
      const entry = findGroupInsideTarget('agent', chatId)
      if (entry) { opened = true; entry.element.click() }
    }
    const watch = new MutationObserver(sync)
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] })
    sync()
    return () => watch.disconnect()
  }, [step, chatId, replay, firstAgent])
  const creationEscape = useLatestTourAction((event: KeyboardEvent) => {
    // A candidate picker or an open menu/sheet owns this Escape, not the guide behind it.
    if (event.key !== 'Escape' || popupOwnsEscape(event)) return
    event.preventDefault()
    event.stopPropagation()
    exit('skipped')
  })
  useEffect(() => {
    if (!creating && !interfaceStep) return
    const key = (event: KeyboardEvent) => creationEscape.current(event)
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [creating, interfaceStep, creationEscape])

  useInterfaceTourProgress(step, measured, target?.element, chatId, targetLaunch?.sessionId, setStep)

  if (closed) return null
  if (!creating && !interfaceStep) return <GroupDetails chatId={chatId} total={route.length} error={error}
    onExit={(status) => exit(status, 'details')} />
  if (!target || !rect) return null
  const next = () => {
    if (interfaceStep) {
      const at = INTERFACE_TOUR_STEPS[INTERFACE_TOUR_STEPS.findIndex(at => at === step) + 1]
      if (at) setStep(at)
      else exit('done')
    } else {
      successful.current = Boolean(result?.replyId && !result.failure)
      setStep('interfaceChats')
    }
  }
  return <TourStepCard step={step} target={target} rect={rect} reachRect={reachRect} route={route} firstAgent={firstAgent}
    afterSend={afterSend} replay={replay} result={result} error={error} creation={creation} next={next} skip={() => exit('skipped')} />
}

function TourStepCard({ step, target, rect, reachRect, route, firstAgent, afterSend, replay, result, error, creation, next, skip }: {
  step: TourStepId; target: NonNullable<ReturnType<typeof readTourTarget>>; rect: DOMRect; reachRect?: DOMRect; route: readonly TourStepId[]
  firstAgent: boolean; afterSend: boolean; replay: boolean; result?: TourResult; error: string | null
  creation?: TourCreation; next: () => void; skip: () => void
}) {
  const { t } = useTranslation('productTour')
  const interfaceStep = interfaceTourStep(step)
  const spotlightRect = step === 'name' || step === 'interfaceChats' ? reachRect ?? rect : rect
  const copy = creationCopy(t, creation) ?? (interfaceStep ? { title: t(`interface.${step}.title`), body: t(`interface.${step}.body`, {
    name: result?.agentName || target.element.querySelector('[data-sidebar-session-title]')?.textContent || '',
  }) } : tourCopy(t, step, firstAgent, result))
  const chapterRoute = interfaceStep ? INTERFACE_TOUR_STEPS : firstAgent ? FIRST_AGENT_STEPS : route
  const index = chapterRoute.findIndex(at => at === step)
  return <div key={step} className="contents">
    <Spotlight anchor={target.element} rect={spotlightRect} reach={reachRect} ringOnly={afterSend} />
    <TourBubble anchor={target.element} anchorRect={target.getRect ? rect : undefined} {...placed(tourPlacement(step, creation?.sending))}
      collisionPadding={12} positionerClassName="product-tour-positioner"
      initialFocus={false} finalFocus={false} testId={`product-tour-step-${step}`} buttonTestIdPrefix="product-tour"
      current={index + 1} total={chapterRoute.length} chapter={interfaceStep ? t('interface.chapter') : undefined} continueAfterLast={firstAgent && step === 'result'} title={copy.title} body={copy.body} error={error}
      note={installNote(t, creation)}
      onSkip={skip}
      primaryLabel={creation?.retry ? t('retry') : undefined}
      onNext={creation?.retry ?? (interfaceStep || result ? next : replay && step === 'agent' ? () => target.element.click() : undefined)} />
  </div>
}

function creationCopy(t: ReturnType<typeof useTranslation<'productTour'>>['t'], creation?: TourCreation) {
  if (creation?.waiting) return { title: t('create.waitingForHost', { device: creation.device }),
    body: t(creation.waiting === 'retry' ? 'create.retryWhenConnected' : 'create.waitForConfirmation') }
  if (creation?.sending) return {
    title: <><LoadingIndicator size="inline" /> {t('create.sendingTitle')}</>,
    body: creation.installing && creation.device ? t('create.installingOnDevice', { name: creation.installing, device: creation.device }) : t('create.sendingBody'),
  }
  if (creation?.failed) return {
    title: creation.noticeTitle ? <span className="product-tour-failure-title">{t('create.failedReason', { noticeTitle: creation.noticeTitle })}</span> : t('create.failedTitle'), body: null,
  }
}

function installNote(t: ReturnType<typeof useTranslation<'productTour'>>['t'], creation?: TourCreation) {
  if (!creation?.installing || creation.sending || creation.failed) return
  return <><LoadingIndicator size="inline" /> {t('create.installing', { name: creation.installing })}</>
}

function useInterfaceTourProgress(step: TourStepId, measured: boolean, element: HTMLElement | undefined, chatId: string | undefined,
  sessionId: string | undefined, setStep: (step: TourStepId) => void) {
  const onResized = useCallback(() => setStep('interfaceSplit'), [setStep])
  const onSplit = useCallback(() => setStep('interfaceAvatar'), [setStep])
  useEffect(() => {
    if (step === 'interfaceSplit' && measured && !element) onSplit()
  }, [step, measured, element, onSplit])
  useInterfaceTourDrag(
    step === 'interfaceResize' ? element : undefined,
    step === 'interfaceSplit' ? element : undefined,
    chatId, sessionId, onResized, onSplit,
  )
}

function tourTargetKey(step: TourStepId, chatId?: string, launch?: TourLaunch, result?: TourResult, creation?: TourCreation) {
  return `${step}:${chatId ?? ''}:${launch?.sessionId ?? ''}:${result?.replyId ?? ''}:${creation?.sending ?? ''}`
}

function readTourTarget(step: TourStepId, build: boolean, afterSend: boolean, chatId?: string, launch?: TourLaunch, result?: TourResult, sending?: boolean) {
  if (build) return findGroupBuildTarget()
  if (afterSend && chatId && launch) return findGroupResultTarget(chatId, launch, result)
  if (step === 'task' && sending && chatId) {
    const key = CSS.escape(chatId)
    const agents = document.querySelector(`[data-inner-sidebar-chat="${key}"] [data-inner-sidebar-section="agents"]`)
    const anchor = visible(agents) ? agents : document.querySelector(`[data-agent-creation-layer="${key}"]`)?.parentElement
    if (anchor && visible(anchor)) return { element: anchor }
  }
  if (step === 'agent' || step === 'task') return findGroupInsideTarget(step, chatId)
  if (step === 'interfaceSplit' && chatId && launch) return findGroupResultTarget(chatId, launch)
  return step === 'interfaceChats' || step === 'interfaceResize' || step === 'interfaceAvatar' ? findInterfaceTourTarget(step) : null
}

function guidePosition(position: TourStepId, launch: TourLaunch | undefined, hasResult: boolean, firstAgent: boolean) {
  if (interfaceTourStep(position)) return { step: position, build: false, afterSend: false, creating: false, preparing: true }
  const step = hasResult ? 'result' : launch ? 'working' : position
  const build = GROUP_BUILD_STEPS.includes(step as never)
  const afterSend = step === 'working' || step === 'result'
  const preparing = step === 'agent' || step === 'task' || (firstAgent && afterSend)
  return { step, build, afterSend, preparing, creating: build || preparing }
}

function tourCopy(t: ReturnType<typeof useTranslation<'productTour'>>['t'], step: TourStepId, firstAgent = false, result?: TourResult) {
  const build = GROUP_BUILD_STEPS.includes(step as never)
  const part = build ? 'group.build' : firstAgent ? 'firstAgent' : 'group.inside'
  const key = `${part}.${result?.offline ? 'offline' : result?.failure ? 'failure' : step}`
  return { title: t(`${key}.title`), body: t(`${key}.${result?.fileName ? 'fileBody' : 'body'}`, { name: result?.agentName ?? '', file: result?.fileName ?? '' }) }
}

function tourPlacement(step: TourStepId, sending?: true): TourPlacement {
  if (step === 'members') return { side: 'top', align: 'end' }
  if (step === 'task' && !sending) return { side: 'top', align: 'start' }
  if (step === 'result') return { side: 'bottom', align: 'start' }
  if (step === 'interfaceAvatar') return { side: 'right', align: 'end' }
  if (step === 'details') return { side: 'bottom', align: 'center' }
  return { side: 'right', align: step === 'name' ? 'center' : 'start' }
}


function GroupDetails({ chatId, total, error, onExit }: {
  chatId?: string; total: number; error: string | null; onExit: (status: 'skipped' | 'done') => void
}) {
  const { t } = useTranslation('productTour')
  const card = useRef<HTMLDivElement>(null)
  const { target, rect, measured } = useElementTarget(`details:${chatId ?? ''}`, () => findGroupInsideTarget('details', chatId), {
    pending: () => !!chatId && !document.querySelector(`[data-chat-slot="${CSS.escape(chatId)}"]`),
  })

  // 普通目标照常能点;之后键盘换步时,焦点回新卡片,不留在刚才的功能入口。
  const focusTarget = () => card.current?.querySelector<HTMLElement>('[data-primary]') ?? card.current
  const hasTarget = !!target
  useLayoutEffect(() => { if (hasTarget) focusTarget()?.focus({ preventScroll: true }) }, [hasTarget])
  useEffect(() => { if (measured && !hasTarget) onExit('done') }, [measured, hasTarget, onExit])

  // Enter / → finish, Esc skips, and Tab stays on the guide.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 高亮的设置入口照常可用。设置盖在非模态导览上方时,键盘由设置自己处理,导览停在原步骤。
      if (pressedIn(event, '[data-settings-modal-card]')) return
      if (event.key === 'Escape') {
        if (popupOwnsEscape(event)) return
        event.preventDefault(); event.stopPropagation(); onExit('skipped'); return
      }
      if (pressedIn(event, TEXT_FIELD)) return
      if (event.key === 'ArrowRight' || event.key === 'Enter') {
        if (event.key === 'Enter' && event.target instanceof HTMLButtonElement && card.current?.contains(event.target)) return
        event.preventDefault()
        onExit('done')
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

  if (!target || !rect) return null
  const { title, body } = tourCopy(t, 'details')
  return <>
    <Spotlight anchor={target.element} rect={rect} />
    <TourBubble
      anchor={target.element} {...placed(tourPlacement('details'))} collisionPadding={12} positionerClassName="product-tour-positioner"
      popupRef={card} initialFocus={focusTarget}
      testId="product-tour-step-details" buttonTestIdPrefix="product-tour"
      current={total} total={total} title={title} body={body} error={error}
      onSkip={() => onExit('skipped')} onNext={() => onExit('done')}
    />
  </>
}
