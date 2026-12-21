import { messageForUser } from '@/lib/userFacingError';
import '@/components/firstRun/first-run-onboarding.css'
import '@/session/renderer/features/apps/app-conversation.css'
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { OCCUPATION_KEYS, OCCUPATION_OTHER_MAX, occupationComplete, type Occupation } from '@gugu/core/shared/firstRun'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { FullScreenLoader } from '../FullScreenLoader'
import { Pencil } from '@/lib/icons'
import { authService } from '../../lib/auth'
import { finishFirstRun, firstRunDoneHere, readFirstRunProgress, readOccupation, rememberFirstRunDone, writeOccupation } from '../../lib/firstRun'
import { useAuth, type AuthUser } from '../../store/auth'
import { rendererLogger } from '../../lib/log'
import { useStepTracker } from '../../lib/diagnostics/useProductEvents'
import '../../i18n/registerMainCatalog'
import { PhoneAgentSetupGate } from '../../mobile/local-agent/PhoneAgentSetupGate'
import { usePhoneViewport } from '../../mobile/usePhoneViewport'
import { useMobileShell } from '@/hooks/useMobileShell'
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
import { watchFirstInstallImportNotices } from '@renderer/features/settings/subscriptions/first-install-import-notice'
import { FirstRunHarness } from './FirstRunHarness'
import { FirstRunTerminal } from './FirstRunTerminal'
import { FirstRunFrame } from './FirstRunFrame'
import { readStoredThemePackSlots } from '@renderer/lib/theme/theme-pack-store'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { AgentInstallHost } from './AgentInstallHost'
import { UI_EVENTS } from '../../lib/uiEvents'
import { readSidebarChatSignals, subscribeSidebarChatSignals } from '@/lib/sidebarChatsBridge'

import { ReferralCodePreview } from '../referralPreview/ReferralPreview'
import { HelpImproveCheck } from '../HelpImprove'

const log = rendererLogger('first-run')

type GateState =
  | { kind: 'loading' }
  | { kind: 'unreadable'; message: string }
  | { kind: 'profile'; occupation: Occupation | null }
  | { kind: 'harness' }
  | { kind: 'terminal' }
  | { kind: 'tourChoice' }
  | { kind: 'tour'; run: number; start: TourStepId; replay: boolean; chatId?: string; launch?: TourLaunch }
  | { kind: 'films' }
  | { kind: 'done' }

/**
 * 新账号的第一次打开(product spec,#7348):登录之后、主界面之前。
 * 走完(或老账号)= 直接画 children;读不到进度 = 如实说 + 重试,❌ 当新账号重走,❌ 当走完放行。
 */

/** 桌面在导览选择页、手机在资料页记下首次引导完成。 */
async function completeFirstRun(): Promise<void> {
  await finishFirstRun()
}
export function FirstRunGate(props: { user: AuthUser; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <FirstRunFlow {...props} />
    </QueryClientProvider>
  )
}

/** Whatever page the first run shows is a step; the product, its tour and its films come after them. */
function useFirstRunSteps(page: GateState['kind']) {
  const waiting = page === 'loading' || page === 'unreadable'
  const finished = page === 'done' || page === 'tour' || page === 'films'
  const steps = useStepTracker('first_run', waiting || finished ? null : page)
  useEffect(() => { if (finished) steps.end('completed') }, [finished, steps])
}

function FirstRunFlow({ user, children }: { user: AuthUser; children: ReactNode }) {
  const { t } = useTranslation('main')
  // The first-run page ends above the keyboard too (@@@phone-keyboard-inset), before the product's shell is mounted.
  usePhoneViewport(useMobileShell())
  const [state, setState] = useState<GateState>({ kind: 'loading' })
  useFirstRunSteps(state.kind)
  const tourRun = useRef(0)
  const pendingTourStar = useRef<{ userId: string; offer: Promise<void> } | null>(null)
  const [groupTourRequest, setGroupTourRequest] = useState<GroupTourRequest | null>(null)
  const done = useCallback(() => { rememberFirstRunDone(user.id); setState({ kind: 'done' }) }, [user.id])
  // 退回上一页时「已填的内容还在」(规范 7-2):选过的 Agent 记在这里,称呼和身份由 FirstRunProfile 从账号读回。
  const harnessPicked = useRef<readonly string[] | null>(null)
  const backToProfile = useCallback(() => {
    setState({ kind: 'loading' })
    readOccupation(user.id)
      .then((occupation) => setState({ kind: 'profile', occupation }))
      .catch((e: unknown) => setState({ kind: 'unreadable', message: messageForUser(e) }))
  }, [user.id])

  // ❌ 等 identityPending 落定再读:身份行在注册那一刻就在(auth.users 的插入触发器),pending 只是「客户端还没补全」;
  // 补全一直落不了地时,等它 = 门口永远转圈,而主界面本来照样能用。补全晚到的称呼 / 头像由 FirstRunProfile 跟上。
  const load = useCallback(() => {
    if (firstRunDoneHere(user.id)) { done(); return }
    setState({ kind: 'loading' })
    readFirstRunProgress(user.id)
      .then((progress) => {
        if (progress.stage === 'done') done()
        // 资料已填、还没走完(进度里这一段仍叫 `intro`,旧版本在这里停在「认识咕咕」):接着走下一个真有的步骤。
        // 手机只有资料那一页:回到它(已填好),「继续」即走完。
        else if (progress.stage === 'intro' && platform.kind === 'electron') {
          harnessPicked.current = progress.harness
          setState({ kind: !progress.harness ? 'harness' : progress.terminalSeen ? 'tourChoice' : 'terminal' })
        }
        else setState({ kind: 'profile', occupation: progress.occupation })
      })
      .catch((e: unknown) => {
        log.error({ error: String(e) }, 'read first-run progress failed')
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
  // 「帮助与导览」(规范 4.3):从第 n 步继续、从头开始、看功能短片。老账号也只从这里看,❌ 自动重放。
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

  // 新用户的明暗跟随系统(owner 11-26),不再问(owner、俊杰 12-05:选主题那一步去掉):走完引导时,这台电脑从没选过
  // 主题(连「咕咕默认」也没点过)就写一次「跟随系统」。出厂值仍是浅色(@@@1424);这台电脑上选过的 ❌ 被改。
  const afterFirstRun = (tour: boolean) => {
    if (readStoredThemePackSlots() === null) writeThemePreference('system')
    if (tour) startTour(null, false)
    else setState({ kind: 'done' })
  }
  const overlay = state.kind === 'tourChoice'
  // 一旦进入过主界面,回到前置页也保留它:嵌入入口每个文档只求值一次。
  const productVisible = ['done', 'tour', 'films'].includes(state.kind) || (overlay && platform.kind === 'electron')
  const [productMounted, setProductMounted] = useState(productVisible)
  if (productVisible && !productMounted) setProductMounted(true)

  const wizard = () => state.kind === 'loading' ? <FullScreenLoader /> : (
    <div className="ta-first-run window-drag-region" data-ta-scope data-testid={`first-run-${state.kind}`}>
      {state.kind === 'unreadable' ? (
        <FirstRunFrame title={t('firstRun.unreadableTitle')} sub={state.message}
          footerEnd={<Button variant="primary" size="lg" className="rounded-full" onClick={load} data-testid="first-run-retry">{t('firstRun.retry')}</Button>} />
      ) : state.kind === 'profile' ? (
        <FirstRunProfile user={user} initial={state.occupation}
          onDone={platform.kind === 'electron' ? () => setState({ kind: 'harness' }) : async () => { await completeFirstRun(); done() }} />
      ) : state.kind === 'harness' ? (
        <FirstRunHarness userId={user.id} initial={harnessPicked.current} onBack={backToProfile}
          onDone={(selected) => { harnessPicked.current = selected; setState({ kind: 'terminal' }) }} />
      ) : state.kind === 'terminal' ? (
        // 选完 Agent 之后(owner 10-27)。开关即时写本机设置;「继续」记下看过这一页,中途退出再进回到这里。
        <FirstRunTerminal userId={user.id} onBack={() => setState({ kind: 'harness' })} onDone={() => setState({ kind: 'tourChoice' })} />
      ) : null}
    </div>
  )

  // Keep the embedded product connected across setup, tour choice, tour and films.
  const content = productMounted || productVisible ? (
    <PhoneAgentSetupGate key={user.id} ownerId={user.id}>
      <div className="contents" inert={!productVisible || overlay} style={productVisible ? undefined : { display: 'none' }}>{children}</div>
      {!productVisible && wizard()}
      {state.kind === 'tourChoice' && <div className="ta-first-run ta-first-run-overlay window-drag-region" data-ta-scope data-testid="first-run-tour-choice">
        <FirstRunTourChoice onBack={() => setState({ kind: 'terminal' })}
          onDone={(tour) => { rememberFirstRunDone(user.id); afterFirstRun(tour) }} /></div>}
      {state.kind === 'tour' && <ProductTour key={`${user.id}:${state.run}`} userId={user.id} steps={TOUR_STEPS} start={state.start} chatId={state.chatId} launch={state.launch} replay={state.replay} onDone={(status, successful) => {
        pendingTourStar.current = status === 'done' && successful === true
          ? { userId: user.id, offer: offerGithubStar(user.id).catch((error: unknown) => log.error({ error: String(error) }, 'offer GitHub star failed')) } : null
        done()
      }} />}
      {state.kind === 'films' && <FeatureFilms onClose={done} />}
      {/* Standalone group replay is explicit only. No second auto-start follows the product guide. */}
      {state.kind === 'done' && platform.kind === 'electron' && <GroupTour key={user.id} userId={user.id} request={groupTourRequest} />}
    </PhoneAgentSetupGate>
  ) : wizard()

  return <>{content}{platform.kind === 'electron' && <AgentInstallHost showNotification={state.kind === 'done'} />}</>
}

function FirstRunProfile({ user, initial, onDone }: { user: AuthUser; initial: Occupation | null; onDone: () => void | Promise<void> }) {
  const { t } = useTranslation('main')
  const { updateUser } = useAuth()
  const [name, setName] = useState(user.nickname)
  const [occupation, setOccupation] = useState<Occupation | null>(initial)
  const [otherText, setOtherText] = useState(initial?.key === 'other' ? initial.text : '')
  const [avatarUrl, setAvatarUrl] = useState(user.avatarUrl)
  const [busy, setBusy] = useState<null | 'avatar' | 'save'>(null)
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const nameEdited = useRef(false)
  const claimReferral = useRef<(() => Promise<boolean>) | null>(null)

  // 身份补全晚到(登录后才落地):人还没动过的称呼、还没有的头像跟上补全后的值;人改过的 ❌ 被覆盖。
  useEffect(() => {
    if (!nameEdited.current) setName(user.nickname)
  }, [user.nickname])
  useEffect(() => {
    setAvatarUrl((current) => current ?? user.avatarUrl)
  }, [user.avatarUrl])

  const chosen: Occupation | null = occupation?.key === 'other' ? { key: 'other', text: otherText } : occupation
  const trimmed = name.trim()
  const canContinue = chosen !== null && !!trimmed && occupationComplete(chosen) && busy === null

  const pickAvatar = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy('avatar')
    setError(null)
    const res = await authService.updateAvatar(user.id, file)
    setBusy(null)
    if (!res.success || !res.avatarUrl) {
      setError(res.error ?? t('firstRun.saveFailed'))
      return
    }
    setAvatarUrl(res.avatarUrl)
    updateUser(user.id, { avatarUrl: res.avatarUrl })
  }

  const submit = async () => {
    if (!canContinue) return
    setBusy('save')
    setError(null)
    try {
      // A typed invitation code is confirmed by this Continue; a refused one keeps the step open with the field's reason.
      if (claimReferral.current && !(await claimReferral.current())) return
      if (trimmed !== user.nickname) {
        const res = await authService.updateNickname(user.id, trimmed)
        if (!res.success) throw new Error(res.error ?? t('firstRun.saveFailed'))
        updateUser(user.id, { nickname: trimmed })
      }
      await writeOccupation(user.id, chosen)
      await onDone()
    } catch (e) {
      log.error({ error: String(e) }, 'save first-run profile failed')
      setError(messageForUser(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <FirstRunFrame step="profile" title={t('firstRun.profileTitle')} sub={t(platform.kind === 'electron' ? 'firstRun.profileSubDesktop' : 'firstRun.profileSub')}
      aside={<>
        <Avatar name={name || user.nickname} avatarUrl={avatarUrl} seed={user.id} isAgent={false} size={88} />
        <Button
          variant="secondary"
          size="sm"
          className="rounded-full"
          onClick={() => fileInput.current?.click()}
          disabled={busy !== null}
          data-testid="first-run-avatar"
        >
          <Pencil size={14} aria-hidden />
          {busy === 'avatar' ? t('firstRun.avatarUploading') : t('firstRun.avatar')}
        </Button>
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => void pickAvatar(e)} />
      </>}
      footerStart={<HelpImproveCheck />}
      footerEnd={<Button
        variant="primary"
        size="lg"
        className="rounded-full"
        disabled={!canContinue}
        onClick={() => void submit()}
        data-testid="first-run-profile-continue"
      >
        {busy === 'save' ? t('firstRun.saving') : t('firstRun.continue')}
      </Button>}>
      <label className="ta-onb-field">
        <span className="ta-field-label">{t('firstRun.nameLabel')}</span>
        <input
          className="ta-input"
          value={name}
          maxLength={40}
          onChange={(e) => {
            nameEdited.current = true
            setName(e.target.value)
          }}
          placeholder={t('firstRun.namePlaceholder')}
          data-testid="first-run-name"
        />
      </label>
      <div className="ta-onb-field">
        <span className="ta-field-label" id="first-run-occupation-label">{t('firstRun.occupationLabel')}</span>
        <div className="ta-onb-chips" role="radiogroup" aria-labelledby="first-run-occupation-label">
          {[...OCCUPATION_KEYS, 'other' as const].map((key) => (
            <Button
              key={key}
              variant="option"
              size="sm"
              role="radio"
              aria-checked={occupation?.key === key}
              className="rounded-full"
              onClick={() => setOccupation(key === 'other' ? { key: 'other', text: otherText } : { key })}
              data-testid={`first-run-occupation-${key}`}
            >
              {t(`firstRun.occupation.${key}`)}
            </Button>
          ))}
        </div>
        {occupation?.key === 'other' ? (
          <input
            className="ta-input"
            value={otherText}
            maxLength={OCCUPATION_OTHER_MAX}
            autoFocus
            onChange={(e) => setOtherText(e.target.value)}
            placeholder={t('firstRun.otherPlaceholder')}
            data-testid="first-run-occupation-other-text"
          />
        ) : null}
      </div>
      <ReferralCodePreview userId={user.id} claimOnContinue={claimReferral} />
      {error ? <p className="ta-onb-error" role="alert">{error}</p> : null}
    </FirstRunFrame>
  )
}

/**
 * 桌面端最后一页(规范 4.1):问一次要不要看功能栏导览。一句话,两个选择。两个都算走完首次引导(记在账号上)。
 */
function FirstRunTourChoice({ onBack, onDone }: { onBack: () => void; onDone: (tour: boolean) => void }) {
  const { t } = useTranslation('main')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const leave = async (tour: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await completeFirstRun()
      onDone(tour)
    } catch (e) {
      log.error({ error: String(e) }, 'finish first run failed')
      setError(messageForUser(e))
      setBusy(false)
    }
  }
  return (
    <FirstRunFrame step="tourChoice" title={t('firstRun.tourChoiceTitle')} sub={t('firstRun.tourChoiceSub')}
      footerStart={<Button variant="ghost" size="lg" className="rounded-full" onClick={onBack} disabled={busy} data-testid="first-run-tour-back">{t('firstRun.back')}</Button>}
      footerEnd={<>
        <Button variant="ghost" size="lg" className="rounded-full" onClick={() => void leave(false)} disabled={busy} data-testid="first-run-tour-skip">{t('firstRun.tourChoiceSkip')}</Button>
        <Button variant="primary" size="lg" className="rounded-full" onClick={() => void leave(true)} disabled={busy} data-testid="first-run-tour-start">{t('firstRun.tourChoiceStart')}</Button>
      </>}>
      {error ? <p className="ta-onb-error" role="alert">{error}</p> : null}
    </FirstRunFrame>
  )
}
