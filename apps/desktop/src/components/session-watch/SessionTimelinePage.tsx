import { replica, useReplica } from '@/lib/replica'
import { recordedContextUsage } from '@renderer/features/sessions/acp/recorded-context-usage'
import { machineRpc } from './sessionpage-rpc'
import { wakeCreditPrompt } from '@/lib/billing/creditExhaustion'
import { usePhoneSessionRetirement } from '@/mobile/local-agent/usePhoneSessionRetirement'
import { AgentDetailsSheet } from '../agentsettings/AgentDetailsSheet'
import { PhoneSessionSidebarControls } from '../../mobile/chat/PhoneSessionSidebarControls'
import { usePhoneSessionSidebar } from '../../mobile/chat/usePhoneSessionSidebar'
import { PhoneSessionBrowser, PHONE_SESSION_BROWSER } from './PhoneSessionBrowser'
import { PhoneLiveWindowConversation, PhoneLiveWindowSurface } from './PhoneLiveWindowConversation'
import { PhoneLiveWindowControl, PhoneLiveWindowTitle } from './PhoneLiveWindowTitle'
import type { FirstPrompt } from './use-timeline-session'
import { observer } from 'mobx-react-lite'
import { useShownAgentName } from '@/hooks/useShownAgentName'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { useSessionRestart } from './useSessionRestart'
import { useTimelineFailureNotice } from './useTimelineFailureNotice'
import { unanswered } from './read-retry'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { showPhoneAppView } from '@/components/appSlot/phoneAppState'
import { useTranslation } from 'react-i18next'
import { PhoneSessionSkills } from '../../mobile/local-agent/PhoneSessionSkillsButton'
import type { Device } from '@gugu/core/shared/types/chat'
import { agentOpensFiles, isAgentHostDevice, isPhoneDevice } from '@gugu/core/cloud/devices'
import { cloudComputerRetryHelps } from '@gugu/core/cloud/cloudComputer'
import { useCloudComputerTalk } from '@/components/cloudComputer/talk'
import { CloudComputerTalkLine } from '@/components/cloudComputer/TalkLine'
import { CloudWakeSteps } from '@/components/cloudComputer/WakeSteps'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { AgentWatchScreen } from './AgentWatchChrome'
import { SessionConversation } from './SessionConversation'
import { enqueueSessionInput, useQueuedSessionInputs } from '@/lib/outbox/kinds/sessionInput'
import { SessionInputQueue } from '@/components/chat/SessionInputQueue'
import { SessionAvatar } from './StatusGlyph'
import { DeviceOfflineHelp } from '@/components/connection/DeviceOfflineHelp'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import { connectionStateOf } from '@/components/connection/connectionState'
import { CloudWakeAction } from './CloudWakeAction'
import { useCloudComputerWake } from '../../hooks/useWakeCloudComputer'
import { deriveAttention } from './agent-watch-store'
import { useShownAgentStatus } from '@/components/chat/useAgentsOnCloudComputer'
import { sessionPresentation } from '@/lib/agent-wait/watch-status'
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation'
import { useAgentWatchSession } from './useAgentWatchSession'
import { WORKSPACE_APP_KIND } from '@renderer/features/chats/chat-tabs/chat-panel-item'
import { useChatFolderName } from '../chat/chatFolderName'
import { SettingsNavRow } from '../chat/groupSettingsUi'
import { DropdownMenu } from '@/components/ui/Menu'
import { type SessionMenuTarget, SessionActions, SessionMenuButton } from './SessionsPage'
import { SessionAppMenu, SessionAppMenuItems } from './SessionAppMenu'
import { useMachineLabel } from './useMachineLabel'
import { SessionAppFrame } from '@/components/appSlot/SessionAppFrame'
import { useInstalledApps } from '@/session/renderer/features/apps/installed-apps'
import { HERE_HOST } from '@/components/appSlot/hereHost'
import type { Reading } from '@/lib/replica'
import { useNetworkOnline } from '@/hooks/useNetworkOnline'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { useMobileShell } from '@/hooks/useMobileShell'
import { hostedInputIds } from './hosted-input-ids'
import { registerSessionTimelinePage } from './sessionTimelinePageRegistry'
import { isOwnedAgentPeer, useOwnedAgentEntries } from '@/lib/ownedAgentConversation'

/**
 * owner 10-16 The App tabs a session offers on the phone: installed, switched on, opening no file — the session page's 「+」
 * on a computer. Their page draws here; their program runs on the session's computer.
 */
function useSessionApps(): Reading<Array<{ kind: string; name: string }>> {
  const installed = useInstalledApps(HERE_HOST)
  return useMemo(() => installed.state === 'value'
    ? { ...installed, value: installed.value.enabledTabContributions.map((entry) => ({ kind: entry.kind, name: installed.value.tabTitle(entry.kind) || entry.title || entry.extensionName })) }
    : installed, [installed])
}

/**
 * 第三张页:一条会话的时间线 + 回复 + 审批/提问。
 *
 * 页头状态是宿主写下的那份读数(`session` 是机器推来的最新一份,见 AgentWatchPage),与列表、提醒、桌面同一句话;
 * 时间线自己的推导(deriveAttention)只管这一页内部:运行时说有一轮在跑(运行时不报时:最后一轮还没结算)线尾画「在干活」。
 */
export const SessionTimelinePage = observer(function SessionTimelinePage({
  device,
  session,
  firstPrompt,
  draft,
  initialAppKind,
  local = false,
  onBack,
}: {
  device: Device
  session: SessionpageSessionSummary
  /** 刚从新建页建成:建它时带的那句(新建页上已经画着),这一页接着画,❌ 换页时让它消失。 */
  firstPrompt?: FirstPrompt
  draft?: { text: string }
  initialAppKind?: string
  /** The session is on this computer: read it over IPC, also without a network. */
  local?: boolean
  onBack: () => void
}) {
  const { t } = useTranslation('main')
  const { t: tc } = useTranslation('common')
  const mobile = useMobileShell()
  // The navigation stack keeps the return destination. The conversation always uses its own controls.
  const sidebar = usePhoneSessionSidebar({ sessionId: session.conversationId, entry: null })
  const { label: machineLabel } = useMachineLabel()
  const phoneHost = isPhoneDevice(device)
  const networkOnline = useNetworkOnline()
  const queuedInputs = useQueuedSessionInputs(session.conversationId)
  // The session menu's actions travel by device RPC, so it follows the network; the timeline itself is local over IPC.
  const reachable = networkOnline && device.is_online && (!phoneHost || isAgentHostDevice(device))
  const online = local || reachable
  // #7199 打开睡着的云电脑上的会话 = 叫醒它的三件事之一;醒了时间线照常连上。
  const { issue: wakeIssue, dropped: wakeDropped, retry: retryWake } = useCloudComputerWake(device)
  const cloudAsleep = device.cloud_computer === 'asleep' || device.cloud_computer === 'waking'
  const [appliedDraft, setAppliedDraft] = useState<typeof draft>(undefined)
  const [sessionMenu] = useState(() => DropdownMenu.createHandle<SessionMenuTarget>())
  // owner 10-16 The App this page shows instead of the timeline, picked from the mode button; null = the timeline.
  const [appKind, setAppKind] = useState<string | null>(initialAppKind ?? null)
  useEffect(() => showPhoneAppView({
    activeSessionId: session.conversationId,
    panes: [{ paneId: 'workspace', focused: true, activeTab: { tabId: appKind ?? session.conversationId, kind: appKind ?? 'session', ...(!appKind ? { agentId: session.conversationId } : {}) } }],
  }), [session.conversationId, appKind])
  // Its back key goes back to the timeline, as its header's back does — not past it to the list (the App is a layer here).
  useBackLayer(() => setAppKind(null), appKind !== null)
  // A draft brought to this session (a cite from its Files App) is the person's next words here: its conversation comes up.
  useEffect(() => { if (draft) setAppKind(null) }, [draft])
  const apps = useSessionApps()
  const browserApp = { kind: PHONE_SESSION_BROWSER, name: translateSessionMessage('workspace.browser') }
  const native = !phoneHost && session.runtime === 'acp' && !!session.nativeInputVersion
  const {
    timeline, phase, error, actionError, dismissActionError, waitingForRecord,
    reload, loadOlder, fillHeld, pendingFirstPrompt, respond, respondingItemId, cancel, cancelling, link, errorCode,
  } =
    useAgentWatchSession(device.device_id, session.conversationId, online, firstPrompt, local)

  const conversation = timeline
  const recovery = useSessionRestart({ deviceId: device.device_id, projectId: session.projectId, sessionId: session.conversationId,
    missing: errorCode === 'record_not_found', online, local,
    onReady: () => { reload() } })
  useTimelineFailureNotice(`${device.device_id}/${session.conversationId}`, error, recovery,
    errorCode === 'journal_unreachable' && error ? { link: error, device: local ? null : machineLabel(device), reload } : null)
  // The directory says a crashed / unplugged machine is online until its lease runs out (about two minutes): its not
  // answering is the earlier fact: the header says 「连接中」 (❌ 「设备离线」); the reads keep trying and the page comes back by itself.
  // This phone's own host says so only once its quick tries ran out (`error`).
  const hostSilent = online && link === 'lost' && (error ? unanswered(errorCode) : !local)
  const answering = online && !hostSilent && !(error && unanswered(errorCode))
  // Header state (owner 11-08: 「连接中」/「设备离线」 in the header, ❌ a banner, ❌ 「未连接」). The directory saying
  // the machine is off and this page's link not answering are separate facts: only the first is 「设备离线」.
  const wakeCredit = wakeCreditPrompt(wakeIssue?.kind, answering)
  const wakeFailed = cloudAsleep && wakeIssue !== null
  // 叫不醒和积分用完,页头已经带着重试 / 充值;这里补页头说不全的:到期带续费、收回,和两句提醒。
  const cloudTalk = useCloudComputerTalk(local ? null : device.device_id, { wakeFailed: false, wake: retryWake })
  const shownTalk = !answering && !wakeCreditPrompt(wakeIssue?.kind, answering) ? cloudTalk : null
  const wakeSteps = cloudAsleep && !answering && !wakeIssue && !wakeDropped && !shownTalk ? <CloudWakeSteps deviceId={device.device_id} /> : null
  const connection = local && !hostSilent ? 'online' as const : connectionStateOf({
    answering,
    deviceOnline: local || device.is_online,
    networkOnline,
    cloudWaking: cloudAsleep,
    cloudWakeFailed: wakeFailed,
  })
  // 买来的那台干不了活时话在对话里说,❌ 再让人「打开咕咕检查网络」。
  const offlineHelp = connection === 'device_offline' && !shownTalk
  const drawnInputIds = mobile ? [...hostedInputIds(conversation.queuedPrompts, conversation.turns)] : undefined

  // 提醒**不在这一页**发:它挂在看管入口的根上(useAgentWatchAlerts),这样在机器列表、
  // 会话列表、乃至刚切走时都叫得住人。这里再发一份的话,正开着这条会话时同一件事会响两次。
  const timelineUnavailable = phase === 'error'
  const attention = timelineUnavailable ? 'idle' : deriveAttention(conversation)
  const foregroundWorking = attention === 'running' || attention === 'waiting' || recovery.pendingPrompt !== null
  const queuedInput = foregroundWorking || queuedInputs.length > 0
  const beforeSend = () => {
    if (mobile && native && queuedInput && session.nativeInputIdentity !== true) {
      throw new Error(t('settings:devices.notice.serverTooOldHint'))
    }
  }
  const send = async (text: string, annotations?: TurnAnnotation[], id?: string) => {
    beforeSend()
    // Voice turns keep their caller-supplied ID and wait in the queue while the agent works.
    await enqueueSessionInput({ deviceId: device.device_id, sessionId: session.conversationId, text,
      queued: id ? queuedInput : false, ...(id ? { id } : {}),
      ...(!id && foregroundWorking ? { steerIfBusy: true as const } : {}),
      ...(annotations?.length ? { annotations } : {}) })
  }
  // Identified agents share the group/avatar reading; transport only governs timeline access.
  const shownStatus = useShownAgentStatus()
  const agentUserId = session.agent?.userId
  useOwnedAgentEntries()
  // The title opens the same owned-agent details as the desktop.
  const detailsAgentId = agentUserId && isOwnedAgentPeer(agentUserId) ? agentUserId : null
  const identity = useAvatarIdentity(agentUserId ?? '')
  const shownName = useShownAgentName({ name: session.title, createdAt: identity?.created_at ?? undefined })
  const retiring = usePhoneSessionRetirement(phoneHost, { local, deviceId: device.device_id, sessionId: session.conversationId, title: shownName })
  // A machine that does not answer: its agent's presence (which outlives it as long as its lease) is not shown. Offline
  // only when the device is; while connecting the avatar claims nothing.
  const presentation = !answering ? (agentUserId && connection === 'device_offline' ? presentAgentStatus({ reading: null, reachability: 'offline' }) : null)
    : shownStatus.presentation(agentUserId, sessionPresentation(session, true, agentUserId))
  // The task's one name is its agent's name: the header says it once.
  const sessionHeader = {
    title: shownName,
    titleLeading: (
      <span className="gg-aw-title-avatar">
        <SessionAvatar agentId={agentUserId} sessionId={session.conversationId} presentation={presentation} />
      </span>
    ),
    subtitle: connection !== 'online' ? (
      <ConnectionStatus
        state={connection}
        word={connection !== 'device_offline' && (wakeFailed || hostSilent) ? tc('connection.unreachable') : undefined}
        lastSeenAt={device.last_seen_at}
        detail={shownTalk ? null : wakeCredit?.text ?? (wakeFailed && wakeIssue ? tc(`cloudComputer.reason.${wakeIssue.kind}`) : null)}
        testId="agent-watch-connection-status"
      />
    ) : undefined,
    headerTestId: 'agent-watch-hero',
  }
  // Keep the same task composer even before a cold offline phone has any timeline.
  // Its durable input queue waits for the host's stable acknowledgement contract.
  // 动作失败贴着**动作发生的地方**显示(输入框正上方),❌ 不跑到页顶去冒充「打不开时间线」——
  // 发送失败时时间线好端端在那儿,页顶那个红框还配一个「重新读取」,对发送毫无意义。
  const sendError = actionError
  const actionErrorNotice = sendError ? (
    <div
      className="gg-aw-action-error"
      data-testid="agent-watch-action-error"
      /*
       * Runtime actions retain their existing accessible banner. Message submission and native queue
       * failures use the shared message-owned notice and retire only with that message's action.
       */
      role="alert"
      aria-live="assertive"
    >
      <span className="gg-aw-action-error-title">{t('agentWatch.composer.sendFailed')}</span>
      <span className="gg-aw-action-error-detail">{sendError}</span>
      <Button
        variant="ghost"
        size="sm"
        data-testid="agent-watch-action-error-dismiss"
        onClick={dismissActionError}
      >
        {t('agentWatch.composer.dismiss')}
      </Button>
    </div>
  ) : null

  const centeredHeader = mobile && appKind === null
  const contextUsage = usePhoneTitleUsage(device.device_id, session.projectId, session.conversationId, local,
    centeredHeader && !!detailsAgentId && answering && !phoneHost && session.runtime === 'acp', foregroundWorking)
  const settings = usePhoneAgentSettings(mobile, detailsAgentId, Boolean(retiring.closedNotice))
  const folderName = useChatFolderName()
  const menuDetails = mobile ? null : detailsAgentId
  const inDetails = centeredHeader && !!settings.open
  const openSessionApp = (kind: string) => { settings.close?.(); setAppKind(kind) }
  const appNavigation = !phoneHost ? {
    appKind,
    onConversation: () => setAppKind(null),
    apps: apps.state === 'value' ? [browserApp, ...apps.value] : [browserApp],
    pending: !!HERE_HOST && apps.state !== 'value',
    onOpenApp: openSessionApp,
  } : null
  const canManage = reachable && !hostSilent
  const appItems = centeredHeader && appNavigation ? <SessionAppMenuItems {...appNavigation} /> : undefined
  // From the session's browser, Back goes to this conversation, not out of it: nothing waits "elsewhere" there.
  const backFrom = mobile && appKind === null ? { conversationId: session.chatId ?? null } : undefined
  const hasFiles = appNavigation?.apps.some(app => app.kind === WORKSPACE_APP_KIND)
  const sessionTools = inDetails && <>
    {hasFiles && <SettingsNavRow title={folderName} testId="agent-details-files" onClick={() => openSessionApp(WORKSPACE_APP_KIND)} />}
    {(canManage || appItems) && <DropdownMenu.Trigger handle={sessionMenu} payload={{ deviceId: device.device_id, session, phoneHost }}
      className="flex min-h-12 w-full items-center text-start text-[length:var(--font-body)] font-medium" data-testid="agent-details-session-actions">
      {t('agentWatch.sessions.menu')}
    </DropdownMenu.Trigger>}
  </>
  const headerActions = (
    <>
      <CloudWakeAction credit={wakeCredit} final={!!wakeIssue && !cloudComputerRetryHelps(wakeIssue.kind)} retry={cloudAsleep && (wakeIssue || wakeDropped) ? retryWake : undefined} />
      {appNavigation && !centeredHeader ? <SessionAppMenu {...appNavigation} /> : null}
      {!inDetails && (canManage || appItems || menuDetails) ? (
        <SessionMenuButton menu={sessionMenu} target={{ deviceId: device.device_id, session, phoneHost }} size="md" testId="agent-watch-session-page-menu" />
      ) : null}
    </>
  )

  if (appKind && appKind !== PHONE_SESSION_BROWSER) {
    return (
      <AgentWatchScreen {...sessionHeader} onBack={() => setAppKind(null)} testId="agent-watch-session-app" actions={headerActions} phoneHeaderRow="session" bodyFill>
        <SessionAppFrame kind={appKind} device={device} session={{ id: session.conversationId, ...(session.projectId ? { projectId: session.projectId } : {}), ...(session.bornInChatId ? { chatId: session.bornInChatId } : {}) }} />
      </AgentWatchScreen>
    )
  }

  return (
    <PhoneLiveWindowConversation enabled={mobile && !phoneHost && appKind === null} deviceId={device.device_id}
      sessionId={session.conversationId} conversationId={session.chatId} agentId={agentUserId}
      connected={connection === 'online'} operating={online && (attention === 'running' || attention === 'waiting')}>
    {live => (
    <AgentWatchScreen
      {...sessionHeader}
      centeredHeader={centeredHeader}
      contextUsage={contextUsage}
      onOpenDetails={settings.open}
      detailsAgentId={centeredHeader ? detailsAgentId : null}
      title={<PhoneLiveWindowTitle name={shownName} scrollable={centeredHeader} />}
      onBack={appKind === PHONE_SESSION_BROWSER ? () => setAppKind(null) : onBack}
      backFrom={backFrom}
      testId="agent-watch-timeline-page"
      actions={headerActions}
      phoneHeaderRow="session"
      bodyFill
    >
      {offlineHelp && <DeviceOfflineHelp name={machineLabel(device)} />}
      {retiring.banner}
      {recovery.canStartFresh ? <Button variant="secondary" onClick={() => { void recovery.startFresh() }} disabled={recovery.busy}>
        {translateSessionMessage('transcript.condition.startFresh')}
      </Button> : null}

      {/* ⚠️ 此前是 `phase !== 'error'`:首次拉取失败就把时间线**和输入框**一起藏掉。
          缓存里有东西时那是白藏；重试耗尽走统一出口，内容照常给。 */}
      <PhoneLiveWindowSurface live={live}>
      <div className={appKind === PHONE_SESSION_BROWSER ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
      {(
        <SessionConversation
          permissionsInWork={settings.permissions}
          closedNotice={retiring.closedNotice}
          composerControls={mobile ? (modelControl, model) => <PhoneSessionSidebarControls key={session.conversationId} settingsHost={settings.host} sidebar={sidebar} modelControl={modelControl} model={model} liveControl={<PhoneLiveWindowControl live={live} />} nativeSkills={phoneHost ? <PhoneSessionSkills menuBar deviceId={device.device_id} sessionId={session.conversationId} online={online} busy={attention === 'running' || attention === 'waiting' || !!pendingFirstPrompt || cancelling} /> : undefined} /> : undefined}
          agentName={shownName}
          agentUserId={agentUserId}
          harness={session.harness}
          timeline={conversation}
          deviceId={device.device_id}
          sessionId={session.conversationId}
          projectId={session.projectId ?? null}
          draft={draft === appliedDraft ? undefined : draft}
          onDraftApplied={() => setAppliedDraft(draft)}
          phoneHost={phoneHost} opensFiles={agentOpensFiles(device)} local={local} nativeRecord={native} hostReachable={answering}
          unseen={session.unseen === true}
          machineLabel={machineLabel(device)}
          sessionRuntime={session.runtime}
          respondingItemId={respondingItemId}
          onRespond={respond}
          onBeforeSend={beforeSend}
          onSend={send}
          onVoiceSend={mobile && native && !local && appKind === null ? (text, id) => send(text, undefined, id) : undefined}
          pendingFirstPrompt={pendingFirstPrompt}
          startupPrompt={recovery.pendingPrompt}
          agentWorking={foregroundWorking}
          timelineUnavailable={timelineUnavailable}
          onStop={cancel}
          stopping={cancelling}
          footerNotice={<>{wakeSteps}<SessionInputQueue sessionId={session.conversationId} waitingForConnection={!answering} inTranscript={drawnInputIds} />{actionErrorNotice}{shownTalk && <CloudComputerTalkLine talk={shownTalk} />}</>}
          onLoadOlder={loadOlder}
          onHeldShown={fillHeld}
          emptyNote={answering && waitingForRecord && (phase === 'loading' || timeline.turns.length > 0) ? (
            /* 刚建的会话:记录要等 agent 写下第一行才有。那时说「正在等它开口」,❌ 不说「正在读取」——
               读取早就成功了,是对面还没写。线上已画着刚发的那句时不说(线程有内容就不画空态):那句本身就是「发出去了」。
               画在线程自己的空态位上,❌ 在线程上方另起一行(撤掉时整条线程跟着上移,owner 10-12「进去就颤两下」)。
               还在读的时候什么都不另画:页头、输入框照常,读到什么画什么(owner 11-23:❌ 骨架屏这一档单独的「加载中」)。 */
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="gg-aw-placeholder" data-testid="agent-watch-waiting-record">{t('agentWatch.timeline.waitingRecord')}</div>
            </div>
          ) : null}
        />
      )}

      </div>
      </PhoneLiveWindowSurface>
      {appKind === PHONE_SESSION_BROWSER && <PhoneSessionBrowser key={`${device.device_id}:${session.conversationId}`} deviceId={device.device_id} sessionId={session.conversationId} onSent={() => setAppKind(null)} />}
      {settings.sheet?.(sessionTools)}
      <SessionActions menu={sessionMenu} onArchived={onBack} appItems={appItems} canManage={canManage} detailsAgentId={menuDetails} />
    </AgentWatchScreen>
    )}
    </PhoneLiveWindowConversation>
  )
})
// PeekSessionTimeline draws this page through the registry: importing it there would close a cycle back through SessionAppFrame.
registerSessionTimelinePage(SessionTimelinePage)

// Closed sessions have no composer to supply live settings. Keep their normal profile entry.
function usePhoneAgentSettings(mobile: boolean, agentId: string | null, closed: boolean) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  if (!mobile || !agentId || closed) return { permissions: mobile }
  return {
    permissions: 'details' as const,
    host,
    open: () => setOpenId(agentId),
    close: () => setOpenId(null),
    sheet: (tools: ReactNode) => openId === agentId && <AgentDetailsSheet agentId={agentId} onClose={() => setOpenId(null)}
      settings={<>{tools}<div ref={setHost} data-testid="agent-details-configuration" /></>} />,
  }
}

const phoneTitleUsage = replica({
  name: 'phoneTitleUsage',
  scope: 'account',
  networkMode: 'always',
  fresh: 0,
  read: async (_owner: string, deviceId: string, projectId: string, sessionId: string, local: boolean) => {
    const [record] = await machineRpc(deviceId, local).sessions.getUnarchivedSession(projectId, sessionId)
    const usage = recordedContextUsage(record, null)
    return usage ? { used: usage.contextUsed, size: usage.contextSize } : null
  },
})

// Keep the last reading during a turn and refresh once when the host finishes.
function usePhoneTitleUsage(deviceId: string, projectId: string, sessionId: string, local: boolean, enabled: boolean, working: boolean) {
  const reading = useReplica(phoneTitleUsage, enabled ? [deviceId, projectId, sessionId, local] : null, { read: !working })
  return reading.state === 'value' ? reading.value : null
}
