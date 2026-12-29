import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  APP_CONSENT_ANSWER_EVENT,
  APP_CONSENT_EVENT,
  type AppConsentAnswerDetail,
  type AppConsentEventDetail,
  type AppConsentRequester,
} from '../../session/shared/extensions/host-actions'
import { useChatStore } from '../../store/chatContext'
import { useMobileShell } from '../../hooks/useMobileShell'
import { Avatar } from '../Avatar'
import { Button } from '../ui/Button'
import { Sheet } from '../ui/Sheet'
import { ConsentBody } from './ConsentDetails'
import { translateSessionMessage } from '../../session/renderer/localization/locale-store'
import { DispatchSheet } from '../chat/DispatchSheet'
import { AppDevicePickerLayer } from '../../session/renderer/features/apps/app-device-picker'
import { SelectionLineLayer } from '../../session/renderer/features/sessions/annotations/selection-line'
import '../settings/settings-content.css'

type Ask = Extract<AppConsentEventDetail, { type: 'ask' }>

/** On a phone, the origin and tool disclosure are presented separately from the requested permissions. */
function installConsentCopy(copy: string, mobile: boolean) {
  if (!mobile) return { description: copy, marketSource: null, hasToolsNote: false }
  const market = translateSessionMessage('apps.consentFromMarket')
  const prefix = `${market}\n\n`
  const marketSource = copy.startsWith(prefix) ? market : null
  const permissions = marketSource ? copy.slice(prefix.length) : copy
  const tools = `\n${translateSessionMessage('apps.consentToolsListed')}`
  const hasToolsNote = permissions.endsWith(tools)
  return { marketSource, hasToolsNote, description: hasToolsNote ? `${permissions.slice(0, -tools.length)}\n${tools}` : permissions }
}

function MobileConsentHeading({ mobile, ask, titleId, onClose }: { mobile: boolean; ask: Ask; titleId: string; onClose: () => void }) {
  if (!mobile) return null
  return <PhoneBottomSheetHeader title={ask.title} titleId={titleId} onClose={onClose}
    leading={ask.requester ? <RequesterFace requester={ask.requester} /> : undefined} />
}

/** D-31 The agent that asked, as the chat list draws it: its face beside 「〈agent〉要装 X」. */
function RequesterFace({ requester }: { requester: AppConsentRequester }) {
  const { identitiesById } = useChatStore('identitiesById')
  const identity = requester.agentUserId ? identitiesById[requester.agentUserId] : undefined
  return (
    <span data-testid="app-consent-requester" className="shrink-0">
      <Avatar size={32} name={requester.name} avatarUrl={identity?.avatar ?? null} seed={requester.agentUserId ?? undefined} isAgent />
    </span>
  )
}

/**
 * An install's consent, asked where the person is (摩擦单 F6): drawn by the shell over whatever is on
 * screen — the group chat, its side panel, the session page — and the view never changes for it. After
 * they answer they are where they were. The session page asks through EXTENSION_CONSENT_EVENT.
 */
export function AppConsentSheet() {
  // And whom a dispatch goes to when the App did not say (`gugu.dispatch(text)`), and an App page's selection menu: the same
  // shell, so what they send goes the way typed words go.
  return (
    <>
      <InstallConsentSheet />
      <DispatchSheet />
      <SelectionLineLayer />
      <AppDevicePickerLayer />
    </>
  )
}

function InstallConsentSheet() {
  const mobile = useMobileShell()
  const { t } = useTranslation('messaging')
  /** Every ask not yet answered, oldest first: a second one waits its turn, ❌ drawn over the first and leaving it unanswered. */
  const [asks, setAsks] = useState<Ask[]>([])
  const ask = asks[0] ?? null
  const titleId = useId()
  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<AppConsentEventDetail>).detail
      if (!detail) return
      if (detail.type === 'ask') {
        detail.shown = true
        setAsks((now) => (now.some((one) => one.requestId === detail.requestId) ? now : [...now, detail]))
      } else if (detail.type === 'close') {
        setAsks((now) => now.filter((one) => one.requestId !== detail.requestId))
      }
    }
    window.addEventListener(APP_CONSENT_EVENT, onEvent)
    return () => window.removeEventListener(APP_CONSENT_EVENT, onEvent)
  }, [])

  if (!ask) return null
  const copy = installConsentCopy(ask.description, mobile)
  const answer = (outcome: AppConsentAnswerDetail['outcome']) => {
    setAsks((now) => now.filter((one) => one.requestId !== ask.requestId))
    const detail: AppConsentAnswerDetail = { requestId: ask.requestId, outcome }
    window.dispatchEvent(new CustomEvent(APP_CONSENT_ANSWER_EVENT, { detail }))
  }
  return (
    // The visible title names the sheet (`titleId`): without it the sheet adds a hidden copy, and the title is read twice.
    <Sheet onClose={() => answer('dismissed')} desktopWidth="440px" mobileFitContent={mobile} focusFrame={mobile} testId="app-consent-sheet" titleId={titleId} zIndex="var(--z-settings-modal)">
      <MobileConsentHeading mobile={mobile} ask={ask} titleId={titleId} onClose={() => answer('dismissed')} />
      <div className={mobile ? "gg-phone-install-consent flex min-h-0 flex-1 flex-col" : "flex min-h-0 flex-1 flex-col gap-3 !p-5"}>
        {!mobile && <div className="flex items-center gap-2">
          {ask.requester ? <RequesterFace requester={ask.requester} /> : null}
          <div id={titleId} className="min-w-0 text-[length:var(--font-title)] font-semibold text-[var(--fg)]">
            {ask.title}
          </div>
        </div>}
        <div className={`gg-phone-install-copy min-h-0 flex-1 overflow-auto text-[length:var(--font-body)] text-[var(--text-secondary)]${mobile ? " [&>div:first-of-type>ul]:pl-0!" : ""}`} data-tools-note={copy.hasToolsNote || undefined}>
          {copy.marketSource && <p className="gg-phone-install-origin">{copy.marketSource}</p>}
          <ConsentBody description={copy.description} details={ask.details} />
          {ask.given ? <div data-testid="app-consent-grant" className="!mt-2 text-[length:var(--font-caption)] leading-normal text-[var(--text-secondary)]">{ask.given.first ? t('chatArea.appEnable.devicesHint') : t('chatArea.appEnable.addsChat', { name: ask.given.chat.name })}</div> : null}
        </div>
        <div className={mobile ? "flex flex-col gap-2" : "flex justify-end gap-2"}>
          <Button variant="ghost" className={mobile ? "w-full justify-start" : undefined} data-testid="app-consent-cancel" onClick={() => answer('declined')}>
            {ask.cancelLabel ?? (ask.requester ? t('chatArea.appEnable.decline') : t('common.cancel'))}
          </Button>
          <Button variant={mobile ? 'primary' : undefined} className={mobile ? "w-full justify-start rounded-full" : undefined} data-testid="app-consent-confirm" onClick={() => answer('confirmed')}>
            {ask.confirmLabel}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
