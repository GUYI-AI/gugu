import { messageForUser } from '@/lib/userFacingError';
import './catalog'
import './product-tour.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { rememberProductTourState, saveProductTourState, type ProductTourState, type TourStepId } from '../../lib/productTour'
import { rendererLogger } from '../../lib/log'
import { setTourOnScreen } from '../../lib/sidebarChatsBridge'
import { TourBubble } from './TourBubble'
import { PAD, placed, useTourTarget, type Target, type TourPlacement } from './tourTargets'

const log = rendererLogger('product-tour')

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
 * 拦点击的是 `reach` 外面那一圈透明的。
 */
export function Spotlight({ rect, reach, tight }: { rect: DOMRect; reach?: DOMRect; tight?: boolean }) {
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
export function ProductTour({ userId, steps, start, onDone }: {
  userId: string
  /** 开始时界面上找得到的步骤(availableTourSteps)。 */
  steps: readonly TourStepId[]
  start: TourStepId
  /** `done`: the last step was finished (its 完成, or it could not be shown); `skipped`: 跳过 / Esc. */
  onDone: (status: 'skipped' | 'done') => void
}) {
  const { t } = useTranslation('productTour')
  const [error, setError] = useState<string | null>(null)
  const saveTail = useRef(Promise.resolve())
  // 导览在屏幕上的这段时间,会话页侧栏的提示让开(#2548)。
  useEffect(() => {
    setTourOnScreen(true)
    return () => setTourOnScreen(false)
  }, [])

  // 进度先在界面上走,再串行存到账号:存是为了换设备接着看,❌ 锁住下一步。
  const persist = (state: ProductTourState) => {
    rememberProductTourState(state)
    saveTail.current = saveTail.current.catch(() => undefined).then(() => saveProductTourState(userId, state)).catch((cause) => {
      log.error({ error: String(cause) }, 'save product tour progress failed')
      setError(messageForUser(cause))
    })
  }
  return <TourSteps steps={steps} start={start} useTarget={useTourTarget} testIdPrefix="product-tour" error={error}
    copy={(step) => ({ title: t(`steps.${step}.title`), body: t(`steps.${step}.body`) })}
    tightSpotlight={(step) => step === 'resizeSidebar'}
    onStep={(step) => { setError(null); persist({ step, status: 'active' }) }}
    onExit={(step, status) => { persist({ step, status }); onDone(status) }} />
}

/**
 * 一段带遮罩的导览走 `steps`(功能栏导览,群引导的进群四步):目标由 `useTarget` 找,开始时找不到的那一步从路线和总数里拿掉。
 * 每换一步叫一次 `onStep`(开始那一刻也叫);跳过 / Esc、走完叫 `onExit`。
 */
export function TourSteps<S extends string>({ steps, start, useTarget, copy, placement, tightSpotlight, testIdPrefix, error, onStep, onExit }: {
  steps: readonly S[]
  start: S
  /** A hook: the same function for the tour's whole life. */
  useTarget: (step: S) => { target: Target | null; rect: DOMRect | null; measured: boolean }
  copy: (step: S) => { title: string; body: string }
  /** Where the card sits; default on the target's right, from its top. */
  placement?: (step: S) => TourPlacement
  tightSpotlight?: (step: S) => boolean
  /** `<prefix>-step-<step>`, `<prefix>-skip` / `-previous` / `-next`. */
  testIdPrefix: string
  error?: string | null
  onStep: (step: S) => void
  onExit: (step: S, status: 'skipped' | 'done') => void
}) {
  const [tourSteps, setTourSteps] = useState(steps)
  const [index, setIndex] = useState(() => Math.max(0, steps.indexOf(start)))
  const [ended, setEnded] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const step = tourSteps[index]
  const { target, rect, measured } = useTarget(step)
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
    <Spotlight rect={rect} tight={tightSpotlight?.(step)} />
    <TourBubble
      anchor={target.element} {...placed(placement?.(step))} collisionPadding={12} positionerClassName="product-tour-positioner"
      popupRef={card} initialFocus={focusTarget}
      testId={`${testIdPrefix}-step-${step}`} buttonTestIdPrefix={testIdPrefix}
      current={index + 1} total={tourSteps.length} title={title} body={body} error={error}
      onSkip={() => exit('skipped')} onPrevious={index > 0 ? previous : undefined} onNext={next}
    />
  </>
}
