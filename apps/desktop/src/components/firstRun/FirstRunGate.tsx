import { messageForUser } from '@/lib/userFacingError';
import '@/components/firstRun/first-run-onboarding.css'
import '@/session/renderer/features/apps/app-conversation.css'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/Button'
import { FullScreenLoader } from '../FullScreenLoader'
import { enterFirstRun, firstRunDoneHere, rememberFirstRunDone } from '../../lib/firstRun'
import type { AuthUser } from '../../store/auth'
import { rendererLogger } from '../../lib/log'
import '../../i18n/registerMainCatalog'
import { PhoneAgentSetupGate } from '../../mobile/local-agent/PhoneAgentSetupGate'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/lib/replica'
import { platform } from '../../platform'
import { ProductTour } from '../productTour/ProductTour'
import { openTourSidebar } from '../productTour/tourTargets'
import type { TourLaunch } from '@/lib/productTourTask'
import { FeatureFilms } from '../productTour/FeatureFilms'
import { GroupTour, type GroupTourRequest } from '../productTour/GroupTour'
import { afterGithubStar, offerGithubStar } from '../productTour/githubStarNotice'
import { TOUR_STEPS, type ProductTourRequest, type TourStepId } from '../../lib/productTour'
import { agentHomeUpgradeResults, showAgentHomeUpgradeNotice } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { holdFirstInstallImportNotices, watchFirstInstallImportNotices } from '@renderer/features/settings/subscriptions/first-install-import-notice'
import { FirstRunFrame } from './FirstRunFrame'
import { readStoredThemePackSlots } from '@renderer/lib/theme/theme-pack-store'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { AgentInstallHost } from './AgentInstallHost'
import { UI_EVENTS } from '../../lib/uiEvents'
import { readSidebarChatSignals, subscribeSidebarChatSignals } from '@/lib/sidebarChatsBridge'

const log = rendererLogger('first-run')

type GateState =
  | { kind: 'loading' }
  | { kind: 'unreadable'; message: string }
  | { kind: 'tour'; run: number; start: TourStepId; replay: boolean; chatId?: string; launch?: TourLaunch }
  | { kind: 'films' }
  | { kind: 'done' }

/**
 * 登录之后、主界面之前。新账号不再过任何引导页(首页就是第一步):记下「走完」就放行。
 * 记不上、读不到 = 如实说 + 重试,❌ 当走完放行。「帮助与导览」里的导览和短片仍从这里打开。
 */
export function FirstRunGate(props: { user: AuthUser; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <FirstRunFlow {...props} />
    </QueryClientProvider>
  )
}

function FirstRunFlow({ user, children }: { user: AuthUser; children: ReactNode }) {
  const { t } = useTranslation('main')
  const [state, setState] = useState<GateState>({ kind: 'loading' })
  const tourRun = useRef(0)
  const pendingTourStar = useRef<{ userId: string; offer: Promise<void> } | null>(null)
  const [groupTourRequest, setGroupTourRequest] = useState<GroupTourRequest | null>(null)
  const done = useCallback(() => { rememberFirstRunDone(user.id); setState({ kind: 'done' }) }, [user.id])

  const load = useCallback(() => {
    if (firstRunDoneHere(user.id)) { done(); return }
    setState({ kind: 'loading' })
    enterFirstRun(user.id)
      .then(({ firstTime, newAccount }) => {
        // 新用户的明暗跟随系统(owner 11-26),不问:这台电脑从没选过主题(连「咕咕默认」也没点过)就写一次
        // 「跟随系统」。出厂值仍是浅色(@@@1424);这台电脑上选过的 ❌ 被改。
        if (firstTime && readStoredThemePackSlots() === null) writeThemePreference('system')
        if (newAccount) holdFirstInstallImportNotices(user.id)
        done()
      })
      .catch((e: unknown) => {
        log.error({ error: String(e) }, 'enter first run failed')
        setState({ kind: 'unreadable', message: messageForUser(e) })
      })
  }, [user.id, done])

  useEffect(load, [load])

  useEffect(() => {
    if (state.kind !== 'done' || platform.kind !== 'electron') return
    let active = true
    void agentHomeUpgradeResults.fetch().then((homes) => {
      if (active) showAgentHomeUpgradeNotice(homes)
    }).catch((error: unknown) => log.error({ error: String(error) }, 'read configuration upgrade notices failed'))
    let stop: (() => void) | undefined
    const start = () => { stop = watchFirstInstallImportNotices(user.id) }
    const pending = pendingTourStar.current
    const cancel = pending?.userId === user.id ? afterGithubStar(pending.offer, start) : (start(), undefined)
    return () => { active = false; cancel?.(); stop?.() }
  }, [state.kind, user.id])

  const startTour = useCallback((from: TourStepId | null, replay = true, chatId?: string, launch?: TourLaunch) => {
    openTourSidebar()
    const start = TOUR_STEPS.find((step) => step === from) ?? 'menu'
    setState({ kind: 'tour', run: ++tourRun.current, start, replay, chatId, launch })
  }, [])
  // 「帮助与导览」(规范 4.3):从第 n 步继续、从头开始、看功能短片。导览只从这里看,❌ 自动播。
  useEffect(() => {
    if (platform.kind !== 'electron') return
    let stopWaiting: (() => void) | undefined
    const reopen = (event: Event) => {
      stopWaiting?.()
      const detail = (event as CustomEvent<ProductTourRequest | undefined>).detail
      setGroupTourRequest(null)
      if (detail?.mode === 'films') setState({ kind: 'films' })
      else if (detail?.mode === 'group') { setState({ kind: 'done' }); setGroupTourRequest({ at: Date.now() }) }
      else if (detail?.mode === 'resume' && detail.chatId) {
        const { chatId, step, launch } = detail
        // A list not yet read (or a failed read) cannot tell us that the group is gone.
        const resume = () => {
          const groups = readSidebarChatSignals()?.listedGroups
          if (!groups) return
          stopWaiting?.()
          if (groups.has(chatId)) startTour(step, true, chatId, launch)
          else startTour(null)
        }
        stopWaiting = subscribeSidebarChatSignals(resume)
        resume()
      }
      else if (detail?.mode === 'resume') startTour(detail.step)
      else startTour(null)
    }
    window.addEventListener(UI_EVENTS.reopenProductTour, reopen)
    return () => { stopWaiting?.(); window.removeEventListener(UI_EVENTS.reopenProductTour, reopen) }
  }, [startTour, user.id])

  // 一旦进入过主界面,回到前置页也保留它:嵌入入口每个文档只求值一次。
  const productVisible = ['done', 'tour', 'films'].includes(state.kind)
  const [productMounted, setProductMounted] = useState(productVisible)
  if (productVisible && !productMounted) setProductMounted(true)

  const waiting = () => state.kind === 'loading' ? <FullScreenLoader /> : (
    <div className="ta-first-run window-drag-region" data-ta-scope data-testid={`first-run-${state.kind}`}>
      {state.kind === 'unreadable' ? (
        <FirstRunFrame title={t('firstRun.unreadableTitle')} sub={state.message}
          action={<Button variant="primary" size="lg" className="rounded-full" onClick={load} data-testid="first-run-retry">{t('firstRun.retry')}</Button>} />
      ) : null}
    </div>
  )

  const content = productMounted || productVisible ? (
    <PhoneAgentSetupGate key={user.id} ownerId={user.id}>
      <div className="contents" inert={!productVisible} style={productVisible ? undefined : { display: 'none' }}>{children}</div>
      {!productVisible && waiting()}
      {state.kind === 'tour' && <ProductTour key={`${user.id}:${state.run}`} userId={user.id} steps={TOUR_STEPS} start={state.start} chatId={state.chatId} launch={state.launch} replay={state.replay} onDone={(status, successful) => {
        pendingTourStar.current = status === 'done' && successful === true
          ? { userId: user.id, offer: offerGithubStar(user.id).catch((error: unknown) => log.error({ error: String(error) }, 'offer GitHub star failed')) } : null
        done()
      }} />}
      {state.kind === 'films' && <FeatureFilms onClose={done} />}
      {/* Standalone group replay is explicit only. No second auto-start follows the product guide. */}
      {state.kind === 'done' && platform.kind === 'electron' && <GroupTour key={user.id} userId={user.id} request={groupTourRequest} />}
    </PhoneAgentSetupGate>
  ) : waiting()

  return <>{content}{platform.kind === 'electron' && <AgentInstallHost showNotification={state.kind === 'done'} />}</>
}
