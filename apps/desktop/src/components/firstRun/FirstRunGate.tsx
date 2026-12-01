import { messageForUser } from '@/lib/userFacingError';
import '@/components/firstRun/first-run-onboarding.css'
import '@/session/renderer/features/apps/app-conversation.css'
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { OCCUPATION_KEYS, OCCUPATION_OTHER_MAX, occupationComplete, type Occupation } from '@gugu/core/shared/firstRun'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { FullScreenLoader } from '../FullScreenLoader'
import { Pencil } from '@/lib/icons'
import { authService } from '../../lib/auth'
import { finishFirstRun, firstRunDoneHere, readFirstRunProgress, readOccupation, rememberFirstRunDone, writeOccupation } from '../../lib/firstRun'
import { useAuth, type AuthUser } from '../../store/auth'
import { rendererLogger } from '../../lib/log'
import '../../i18n/registerMainCatalog'
import { PhoneAgentSetupGate } from '../../mobile/local-agent/PhoneAgentSetupGate'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/lib/replica'
import { platform } from '../../platform'
import { ProductTour } from '../productTour/ProductTour'
import { availableTourSteps } from '../productTour/tourTargets'
import { FeatureFilms } from '../productTour/FeatureFilms'
import type { ProductTourRequest, TourStepId } from '../../lib/productTour'
import { agentHomeUpgradeResults, showAgentHomeUpgradeNotice } from '@renderer/features/settings/subscriptions/agent-home-upgrade-notice'
import { watchFirstInstallImportNotices } from '@renderer/features/settings/subscriptions/first-install-import-notice'
import { FirstRunHarness } from './FirstRunHarness'
import { FirstRunTerminal } from './FirstRunTerminal'
import { FirstRunThemePicker } from './FirstRunThemePicker'
import { readStoredThemePackSlots } from '@renderer/lib/theme/theme-pack-store'
import { FirstRunInstallProvider } from './FirstRunInstallProvider'
import { UI_EVENTS } from '../../lib/uiEvents'
import { enrollSampleProject } from '../../lib/sampleProject'

import { ReferralCodePreview } from '../referralPreview/ReferralPreview'
import { HelpImproveCheck } from '../HelpImprove'

const log = rendererLogger('first-run')

// 全屏步骤的顺序(规范 4.1):每页顶上写「n / N」,N 只数这台设备真会走的页。
// 没有「认识咕咕」那一步(owner 11-12):助理是 App,认识它在 App 里;开通也从 App 自己的介绍页开始。
type StepKind = 'profile' | 'harness' | 'terminal' | 'tourChoice'
// 桌面端最后一页问一次要不要看功能栏导览(规范 4.1:由人自己选择开始);导览只有桌面端有。手机只有资料那一页。
const STEPS: readonly StepKind[] = platform.kind === 'electron' ? ['profile', 'harness', 'terminal', 'tourChoice'] : ['profile']
function StepCount({ step }: { step: StepKind }) {
  const { t } = useTranslation('main')
  // 只有一页(手机)就不写「1 / 1」。
  const steps = STEPS
  if (steps.length < 2) return null
  return <p className="first-run-step-count" data-testid="first-run-step-count">{t('firstRun.stepCount', { current: steps.indexOf(step) + 1, total: steps.length })}</p>
}

type GateState =
  | { kind: 'loading' }
  | { kind: 'unreadable'; message: string }
  | { kind: 'profile'; occupation: Occupation | null }
  | { kind: 'harness' }
  | { kind: 'terminal' }
  | { kind: 'tourChoice' }
  | { kind: 'theme'; tour: boolean }
  | { kind: 'tour'; steps: readonly TourStepId[]; start: TourStepId }
  | { kind: 'films' }
  | { kind: 'done' }

/**
 * 新账号的第一次打开(product spec,#7348):登录之后、主界面之前。
 * 走完(或老账号)= 直接画 children;读不到进度 = 如实说 + 重试,❌ 当新账号重走,❌ 当走完放行。
 */

/** 走完首次引导时做的两件事(示例项目、记在账号上):桌面在问导览那一页,手机在资料那一页的「继续」。 */
async function completeFirstRun(userId: string): Promise<void> {
  await enrollSampleProject(userId)
  await finishFirstRun()
}
export function FirstRunGate(props: { user: AuthUser; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <FirstRunFlow {...props} />
    </QueryClientProvider>
  )
}

function FirstRunFlow({ user, children }: { user: AuthUser; children: ReactNode }) {
  const { t } = useTranslation('main')
  const progress = useFirstRunProgress(user)
  const { state, setState, done } = progress
  useFirstRunInstallNotices(state.kind, user)
  const afterTheme = useFirstRunTour(setState)
  const overlay = state.kind === 'tourChoice'
  // 一旦进入过主界面,回到前置页也保留它:嵌入入口每个文档只求值一次。
  const productVisible = state.kind === 'done' || state.kind === 'theme' || state.kind === 'tour' || state.kind === 'films' || (overlay && platform.kind === 'electron')
  const [productMounted, setProductMounted] = useState(productVisible)
  if (productVisible && !productMounted) setProductMounted(true)

  const wizard = renderFirstRunWizard(user, t, progress)

  // Keep the embedded product connected across setup, tour choice, tour and films.
  const content = productMounted || productVisible ? (
    <PhoneAgentSetupGate key={user.id} ownerId={user.id}>
      <div className="contents" inert={!productVisible || overlay} style={productVisible ? undefined : { display: 'none' }}>{children}</div>
      {!productVisible && wizard}
      {state.kind === 'tourChoice' && <div className="ta-first-run ta-first-run-overlay" data-ta-scope data-testid="first-run-tour-choice"><div className="ta-onb"><StepCount step="tourChoice" />
        <FirstRunTourChoice userId={user.id} onBack={() => setState({ kind: 'terminal' })}
          onDone={(tour) => { rememberFirstRunDone(user.id); if (readStoredThemePackSlots() === null) setState({ kind: 'theme', tour }); else afterTheme(tour) }} /></div></div>}
      {/* 新用户进主界面先挑一次主题(owner 11-26):背后就是真界面,点卡片实时换。关掉后才接导览。只走这一次:
          走完已经记在账号和本机上(上一行),中途退出也不会再弹。主题按电脑存:这台电脑上已经选过(别的账号选的)就不问。 */}
      {state.kind === 'theme' && <FirstRunThemePicker onClose={() => afterTheme(state.tour)} />}
      {state.kind === 'tour' && <ProductTour key={user.id} userId={user.id} steps={state.steps} start={state.start} onDone={done} />}
      {state.kind === 'films' && <FeatureFilms onClose={done} />}
    </PhoneAgentSetupGate>
  ) : wizard

  return platform.kind === 'electron'
    ? <FirstRunInstallProvider showNotification={state.kind === 'done'}>{content}</FirstRunInstallProvider>
    : content
}

function useFirstRunProgress(user: AuthUser) {
  const [state, setState] = useState<GateState>({ kind: 'loading' })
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
          if (!progress.harness) setState({ kind: 'harness' })
          else setState({ kind: progress.terminalSeen ? 'tourChoice' : 'terminal' })
        }
        else setState({ kind: 'profile', occupation: progress.occupation })
      })
      .catch((e: unknown) => {
        log.error({ error: String(e) }, 'read first-run progress failed')
        setState({ kind: 'unreadable', message: messageForUser(e) })
      })
  }, [user.id, done])

  useEffect(load, [load])

  return { state, setState, done, harnessPicked, backToProfile, load }
}

function useFirstRunInstallNotices(stage: GateState['kind'], user: AuthUser): void {
  useEffect(() => {
    if (stage !== 'done' || platform.kind !== 'electron') return
    let active = true
    void agentHomeUpgradeResults.fetch().then((homes) => {
      if (active) showAgentHomeUpgradeNotice(homes)
    }).catch((error: unknown) => log.error({ error: String(error) }, 'read configuration upgrade notices failed'))
    const stop = watchFirstInstallImportNotices(user.id)
    return () => { active = false; stop() }
  }, [stage, user.id])
}

function useFirstRunTour(setState: Dispatch<SetStateAction<GateState>>) {
  const startTour = useCallback((from: TourStepId | null) => {
    const steps = availableTourSteps()
    // 一格都找不到(功能栏没画出来):不弹指向空白的卡片(规范 2.3),直接进主界面。
    if (!steps.length) { setState({ kind: 'done' }); return }
    setState({ kind: 'tour', steps, start: from && steps.includes(from) ? from : steps[0] })
  }, [setState])
  // 「帮助与导览」(规范 4.3):从第 n 步继续、从头开始、看功能短片。老账号也只从这里看,❌ 自动重放。
  useEffect(() => {
    if (platform.kind !== 'electron') return
    const reopen = (event: Event) => {
      const detail = (event as CustomEvent<ProductTourRequest | undefined>).detail
      if (detail?.mode === 'films') setState({ kind: 'films' })
      else startTour(detail?.mode === 'resume' ? detail.step : null)
    }
    window.addEventListener(UI_EVENTS.reopenProductTour, reopen)
    return () => window.removeEventListener(UI_EVENTS.reopenProductTour, reopen)
  }, [setState, startTour])

  const afterTheme = (tour: boolean) => { if (tour) startTour(null); else setState({ kind: 'done' }) }
  return afterTheme
}

function renderFirstRunWizard(
  user: AuthUser,
  t: TFunction<'main'>,
  { state, setState, done, harnessPicked, backToProfile, load }: ReturnType<typeof useFirstRunProgress>,
) {
  return state.kind === 'loading' ? <FullScreenLoader /> : (
    <div className="ta-first-run" data-ta-scope data-testid={`first-run-${state.kind}`}>
      <div className={`ta-onb${state.kind === 'harness' ? ' first-run-harness-panel' : state.kind === 'terminal' ? ' first-run-terminal-panel' : ''}`}>
        {state.kind === 'unreadable' ? (
          <>
            <h1 className="ta-onb-title">{t('firstRun.unreadableTitle')}</h1>
            <p className="ta-onb-sub">{state.message}</p>
            <div className="ta-onb-actions">
              <Button variant="primary" size="lg" className="rounded-full" onClick={load} data-testid="first-run-retry">
                {t('firstRun.retry')}
              </Button>
            </div>
          </>
        ) : state.kind === 'profile' ? (
          <FirstRunProfile step={<StepCount step="profile" />} user={user} initial={state.occupation}
            onDone={platform.kind === 'electron' ? () => setState({ kind: 'harness' }) : async () => { await completeFirstRun(user.id); done() }} />
        ) : state.kind === 'harness' ? (
          <>
            <StepCount step="harness" />
            <FirstRunHarness userId={user.id} initial={harnessPicked.current} onBack={backToProfile}
              onDone={(selected) => { harnessPicked.current = selected; setState({ kind: 'terminal' }) }} />
          </>
        ) : state.kind === 'terminal' ? (
          // 选完 Agent 之后(owner 10-27)。开关即时写本机设置;「继续」记下看过这一页,中途退出再进回到这里。
          <>
            <StepCount step="terminal" />
            <FirstRunTerminal userId={user.id} onBack={() => setState({ kind: 'harness' })} onDone={() => setState({ kind: 'tourChoice' })} />
          </>
        ) : null}
      </div>
    </div>
  )
}

function FirstRunProfile({ user, initial, step, onDone }: { user: AuthUser; initial: Occupation | null; step: ReactNode; onDone: () => void | Promise<void> }) {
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
  const canContinue = name.trim().length > 0 && occupationComplete(chosen) && busy === null

  const effects = { user, updateUser, setBusy, setError, t }
  const pickAvatar = (e: ChangeEvent<HTMLInputElement>) => uploadFirstRunAvatar(e, { ...effects, setAvatarUrl })
  const submit = () => submitFirstRunProfile({ ...effects, canContinue, chosen, name, avatarUrl, claimReferral, onDone })

  return (
    <>
      {step}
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
      <h1 className="ta-onb-title">{t('firstRun.profileTitle')}</h1>
      <p className="ta-onb-sub">{t(platform.kind === 'electron' ? 'firstRun.profileSubDesktop' : 'firstRun.profileSub')}</p>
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
      <div className="ta-onb-actions ta-onb-actions-stack">
        <Button
          variant="primary"
          size="lg"
          className="rounded-full ta-onb-primary"
          disabled={!canContinue}
          onClick={() => void submit()}
          data-testid="first-run-profile-continue"
        >
          {busy === 'save' ? t('firstRun.saving') : t('firstRun.continue')}
        </Button>
        <HelpImproveCheck />
      </div>
    </>
  )
}

type FirstRunProfileEffects = {
  user: AuthUser
  updateUser: ReturnType<typeof useAuth>['updateUser']
  setBusy: (busy: null | 'avatar' | 'save') => void
  setError: (error: string | null) => void
  t: TFunction<'main'>
}

async function uploadFirstRunAvatar(
  e: ChangeEvent<HTMLInputElement>,
  { user, updateUser, setBusy, setError, t, setAvatarUrl }: FirstRunProfileEffects & { setAvatarUrl: (url: string) => void },
): Promise<void> {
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
  updateUser({ ...user, avatarUrl: res.avatarUrl })
}

async function submitFirstRunProfile({
  user, updateUser, setBusy, setError, t, canContinue, chosen, name, avatarUrl, claimReferral, onDone,
}: FirstRunProfileEffects & {
  canContinue: boolean
  chosen: Occupation | null
  name: string
  avatarUrl: AuthUser['avatarUrl']
  claimReferral: RefObject<(() => Promise<boolean>) | null>
  onDone: () => void | Promise<void>
}): Promise<void> {
  if (!canContinue || !chosen) return
  setBusy('save')
  setError(null)
  try {
    // A typed invitation code is confirmed by this Continue; a refused one keeps the step open with the field's reason.
    if (claimReferral.current && !(await claimReferral.current())) return
    const trimmed = name.trim()
    if (trimmed !== user.nickname) {
      const res = await authService.updateNickname(user.id, trimmed)
      if (!res.success) throw new Error(res.error ?? t('firstRun.saveFailed'))
      updateUser({ ...user, nickname: trimmed, avatarUrl })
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

/**
 * 桌面端最后一页(规范 4.1):问一次要不要看功能栏导览。一句话,两个选择。两个都算走完首次引导(记在账号上)。
 */
function FirstRunTourChoice({ userId, onBack, onDone }: { userId: string; onBack: () => void; onDone: (tour: boolean) => void }) {
  const { t } = useTranslation('main')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const leave = async (tour: boolean) => {
    setBusy(true)
    setError(null)
    try {
      await completeFirstRun(userId)
      onDone(tour)
    } catch (e) {
      log.error({ error: String(e) }, 'finish first run failed')
      setError(messageForUser(e))
      setBusy(false)
    }
  }
  return (
    <>
      <h1 className="ta-onb-title">{t('firstRun.tourChoiceTitle')}</h1>
      <p className="ta-onb-sub">{t('firstRun.tourChoiceSub')}</p>
      {error ? <p className="ta-onb-error" role="alert">{error}</p> : null}
      <div className="ta-onb-actions ta-onb-actions-stack">
        <Button variant="primary" size="lg" className="rounded-full ta-onb-primary" onClick={() => void leave(true)} disabled={busy} data-testid="first-run-tour-start">{t('firstRun.tourChoiceStart')}</Button>
        <div className="flex items-center justify-center self-center">
          <Button variant="ghost" size="sm" className="rounded-full" onClick={onBack} disabled={busy} data-testid="first-run-tour-back">{t('firstRun.back')}</Button>
          <Button variant="ghost" size="sm" className="rounded-full" onClick={() => void leave(false)} disabled={busy} data-testid="first-run-tour-skip">{t('firstRun.tourChoiceSkip')}</Button>
        </div>
      </div>
    </>
  )
}
