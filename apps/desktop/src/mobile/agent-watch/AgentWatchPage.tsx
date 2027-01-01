import type { FirstPrompt } from '../../components/session-watch/use-timeline-session'
import { messageForUser } from '@/lib/userFacingError';
import { groupJoinDenialKey } from '@/lib/groupAgentJoin';
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { useToast } from '@/components/toastContext'
import { useAuth } from '@/store/auth'
import { rendererLogger } from '@/lib/log'
import { loadedView } from '@/lib/loadedView'
import { cancelIdle, scheduleIdle } from '@session-chat/components/engine/dom-utils'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { AppShowSessionDetail } from '@/session/shared/extensions/app-runtime-protocol'
import { useDevicesStore } from '@/store/devicesContext'
import { usePhoneAgentsOffered } from '@/lib/devices/phoneAgentsOffered'
import { useBackLayer } from '@/components/ui/sheetStack'
import { navigateMobile, skipMobileTransition } from '../navigateMobile'
import { useAgentWatchAlerts, useAgentWatchFocus } from './useAgentWatchAlerts'
import { requestAlertPermissionOnce } from '@/lib/systemPermissions'
import { rowOpens, useLiveDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { ProjectsPage } from './ProjectsPage'
import { SessionTimelinePage } from '../../components/session-watch/SessionTimelinePage'
import '../../components/session-watch/agent-watch.css'
import '../../components/session-watch/phone-conversation.css'
import { PhoneAgentGrants } from '../local-agent/PhoneAgentGrants'
import { PhoneAgentActions } from '../local-agent/PhoneAgentActions'
import '@/i18n/registerMobileWorkspaceCatalog'

const log = rendererLogger('mobile/agent-watch')
// The composer thread (assistant-ui) is split off; the phone shell loads it while idle, so the new-agent page renders in the
// same frame as the tap that opens it (@@@sync-once-loaded), with no blank page in between.
const createSessionPage = loadedView(async () => (await import('./CreateSessionPage')).CreateSessionPage)
const CreateSessionPage = createSessionPage.View

/** 「项目」标签页自己管理返回栈，根页上可以打开时间线或新建任务。 */
// 「我的」须用这页替换 detail 壳，避免与 PaneHeader 叠成两个返回键，其中一个会直接退回「我的」。
type AgentWatchRoute =
  /** reveal 把外部点名的文件夹或不可打开的会话定位到根页。 */
  | { name: 'projects'; reveal?: { deviceId: string; sessionId: string } | { deviceId: string; folder: string } }
  /** `deviceId` = 会话所在的机器(跨机器的子会话在它自己那台上打开)。 */
  | { name: 'timeline'; deviceId: string; session: SessionpageSessionSummary; firstPrompt?: FirstPrompt; appKind?: string; draft?: { text: string }; innerSidebarEntry?: string }
  /** 新建任务(DESIGN 点击路径 4a):根页的 + 直接进来,项目与机器是页上带默认值的两行,❌ 先选机器。 */
  | { name: 'create' }

/** 看管订阅与「后台守着」常驻通知:挂在移动壳根上,切 tab 不拆。 */
export function AgentWatchRoot() {
  const { devices, phones = [], loading, error } = useDevicesStore()
  const all = [...devices, ...phones]
  useAgentWatchAlerts(all, { rosterRead: !loading && error === null })
  return <><PhoneAgentGrants /><PhoneAgentActions /></>
}

// #7199 The Projects root shows sessions grouped by machine. An App reveal targets its original group even if its row is not openable.
type AgentWatchPageProps = {
  /** 「项目」tab 是不是当前 tab。手机壳里这张页常驻在横滑分页器里,切走时也挂着。 */
  active: boolean
  onExit: () => void
  /** 报出当前在哪一层,好让外壳决定要不要收起底部 tab 栏(时间线页与新建页要把整屏让给输入框)。 */
  onRouteChange?: (name: AgentWatchRoute['name']) => void
  /** 每变一次 = 外面要建 agent(联系人页的「新建 Agent」):直接进新建页,与根页的 + 同一步。 */
  createRequest?: number
  /** The create action came from a route already visible in this layer. */
  createFromCurrentRoute?: boolean
  /** 每来一个新的 = 一个 App 点名了这条会话(`gugu.showSession`,useAppShowSession):进它的时间线,与在列表里点那一行同一步。 */
  openRequest?: AppShowSessionDetail | null
  /** 从群里派的任务建好了:回到那个群。 */
  onOpenGroupChat?: (chatId: string) => void
}

export function AgentWatchPage({
  active,
  onExit,
  onRouteChange,
  createRequest,
  createFromCurrentRoute = false,
  openRequest,
  onOpenGroupChat,
}: AgentWatchPageProps) {
  const { t: tWorkspace } = useTranslation('mobileWorkspace')
  const { t: tMessaging } = useTranslation('messaging')
  const ownerId = useAuth().user?.id ?? null
  const { devices: hosts, phones } = useDevicesStore()
  const phoneAgents = usePhoneAgentsOffered()
  const devices = useMemo(() => [...new Map([...hosts, ...(phoneAgents ? phones ?? [] : [])].map((one) => [one.device_id, one])).values()], [hosts, phones, phoneAgents])
  const { toast } = useToast()
  const { routes, route, navigate, setRoute, goBack } =
    useAgentWatchNavigation({ active, onExit, onRouteChange, openRequest, createRequest, createFromCurrentRoute })
  // 项目页的滚动位置:进时间线再回来页面是重新挂的,滚回离开时的地方。
  const projectsScroll = useRef(0)

  // 订阅在 AgentWatchRoot;这里只读会话目录,并报正盯着的那条(它不弹横幅:页头状态词已经在说这件事)。
  const live: Partial<ReturnType<typeof useLiveDeviceSessions>> = useLiveDeviceSessions()

  // 路由存设备 ID，设备行实时读，避免沿用进页时的在线状态。
  const device = route.name === 'timeline' ? devices.find((d) => d.device_id === route.deviceId) : undefined
  useAgentWatchFocus(active && device && route.name === 'timeline' ? { deviceId: route.deviceId, sessionId: route.session.conversationId } : null)
  // 智能体会话不论从项目页、聊天列表还是「在会话页打开」进来,都落到这条时间线:在这里问一次通知权限。
  useEffect(() => {
    if (active && route.name === 'timeline') requestAlertPermissionOnce()
  }, [active, route.name])
  // The fallback root must also restore the shell's bottom navigation and back stack.
  useEffect(() => {
    if (route.name === 'timeline' && !device) navigate([{ name: 'projects' }], 'replace')
  }, [route, device, navigate])

  useBackLayer(goBack, active)
  // This page stays mounted under the phone's list pages: load the new-agent page while idle, so the pencil opens it at once.
  useEffect(() => {
    const idle = scheduleIdle(() => void createSessionPage.ensure())
    return () => cancelIdle(idle)
  }, [])

  const onCreated: ComponentProps<typeof CreateSessionPage>['onCreated'] = (host, session, firstPrompt, result) => {
    const group = isPhoneDevice(host) ? result?.birthGroup : undefined
    if (group?.status === 'failed') {
      log.error({ deviceId: host.device_id, sessionId: session.conversationId, chatId: group.chatId, reason: group.error ?? null }, 'phone agent created but group join failed')
      // 群满／已解散等已知拒绝报具体原因；只有认不出的才显示通用错误。
      const denial = groupJoinDenialKey(group.error)
      if (denial) toast(tWorkspace('groupJoinDenied'), 'error', tMessaging(denial))
      else toast(tWorkspace('groupJoinFailed'), 'error', messageForUser(group.error))
    }
    if (group?.chatId && onOpenGroupChat && (group.status === 'joined' || group.status === 'pending_approval')) {
      if (group.status === 'pending_approval') toast(tWorkspace('groupJoinPending'), 'success')
      navigate([{ name: 'projects' }], 'replace')
      onOpenGroupChat(group.chatId)
    } else {
      navigate([...routes.slice(0, -1), { name: 'timeline', deviceId: host.device_id, session, firstPrompt }], 'replace')
    }
  }

  if (route.name === 'timeline' && device) {
    // 路由里那份是点进来那一刻的快照;页头状态要跟着机器推来的那份走(与列表、提醒同一份读数)。
    const here = live[device.device_id]
    const liveSession = here && !here.cached ? here.sessions.find((s) => s.conversationId === route.session.conversationId) : undefined
    return (
      <SessionTimelinePage
        key={`${device.device_id}:${route.session.conversationId}:${route.appKind ?? ''}`}
        device={device}
        initialAppKind={route.appKind}
        innerSidebarEntry={route.innerSidebarEntry}
        session={liveSession ?? route.session}
        firstPrompt={route.firstPrompt}
        draft={route.draft}
        onBack={goBack}
      />
    )
  }

  if (route.name === 'create') {
    return (
      <Suspense fallback={null}>
        <CreateSessionPage
          key={ownerId}
          onBack={goBack}
          // Replace the submitted form so the new conversation returns to the same entry.
          onCreated={onCreated}
        />
      </Suspense>
    )
  }

  return (
    <ProjectsPage
      scrollMemo={projectsScroll}
      onBack={goBack}
      reveal={route.name === 'projects' ? route.reveal : undefined}
      onCreate={() => setRoute({ name: 'create' })}
      onOpenSession={(deviceId, session) => {
        setRoute({ name: 'timeline', deviceId, session })
      }}
    />
  )
}

function agentWatchRequestedRoute(openRequest: AppShowSessionDetail): AgentWatchRoute {
  if ('folder' in openRequest) return { name: 'projects', reveal: openRequest }
  const { deviceId, session, tabKind, draft, innerSidebarEntry } = openRequest
  return rowOpens(session)
    ? { name: 'timeline', deviceId, session, innerSidebarEntry, ...(tabKind ? { appKind: tabKind } : {}), ...(draft ? { draft } : {}) }
    : { name: 'projects', reveal: { deviceId, sessionId: session.conversationId } }
}

function useAgentWatchNavigation({
  active, onExit, onRouteChange, openRequest, createRequest, createFromCurrentRoute,
}: Pick<AgentWatchPageProps, 'active' | 'onExit' | 'onRouteChange' | 'openRequest' | 'createRequest' | 'createFromCurrentRoute'>) {
  // 只记录实际走过的页。外部直达会话时,项目列表没有被访问,不能成为它的父页。
  // 建 agent 的请求只认「变了」:重挂时带着旧计数不能自己跳进去。
  const [navigation, setNavigation] = useState(() => ({ routes: [{ name: 'projects' }] as AgentWatchRoute[], request: openRequest, create: createRequest }))
  const { routes, request: seenOpenRequest, create: seenCreateRequest } = navigation
  const route = routes[routes.length - 1]!
  // Consume an external destination before committing the newly visible layer. A passive
  // navigation would first expose Projects and capture it as the old view-transition page.
  // A create request is such a destination too: the shell opens the layer with it in one navigation.
  if (openRequest && openRequest !== seenOpenRequest) {
    setNavigation({ ...navigation, request: openRequest, routes: [agentWatchRequestedRoute(openRequest)] })
  } else if (createRequest !== seenCreateRequest) {
    // Keep visited pages as the return path. Reopening creation replaces its draft page.
    const parent = createFromCurrentRoute ? routes.filter((entry) => entry.name !== 'create') : []
    setNavigation({ ...navigation, create: createRequest, routes: [...parent, { name: 'create' }] })
  } else if (!active && (route.name !== 'projects' || route.reveal)) {
    // Unmount the editor in the commit that hides its layer. Removing it later under
    // content-visibility: hidden crashes Android WebView 113. The next preview starts at Projects.
    setNavigation({ ...navigation, routes: [{ name: 'projects' }] })
  }
  const presentedRequest = useRef(seenOpenRequest)
  useLayoutEffect(() => {
    if (presentedRequest.current === seenOpenRequest) return
    presentedRequest.current = seenOpenRequest
    skipMobileTransition()
  }, [seenOpenRequest])
  useLayoutEffect(() => { onRouteChange?.(route.name) }, [route.name, onRouteChange])
  const navigate = useCallback((next: AgentWatchRoute[], direction: 'push' | 'pop' | 'replace') => {
    // Skipping a View Transition still runs its update callback. A newer external
    // request must reject route writes queued before that destination was accepted.
    const update = () => setNavigation(current => current.request === seenOpenRequest ? { ...current, routes: next } : current)
    if (active) navigateMobile(update, direction, direction === 'replace' && route.name === 'create' && next.at(-1)?.name === 'timeline')
    else update()
  }, [active, seenOpenRequest, route.name])
  const setRoute = useCallback((next: AgentWatchRoute) => navigate([...routes, next], 'push'), [navigate, routes])
  const goBack = useCallback(() => {
    if (routes.length > 1) navigate(routes.slice(0, -1), 'pop')
    else onExit()
  }, [navigate, routes, onExit])
  return { routes, route, navigate, setRoute, goBack }
}
