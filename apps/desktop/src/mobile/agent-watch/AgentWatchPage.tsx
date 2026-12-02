import type { FirstPrompt } from '../../components/session-watch/use-timeline-session'
import { messageForUser } from '@/lib/userFacingError';
import { groupJoinDenialKey } from '@/lib/groupAgentJoin';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { Device } from '@gugu/core/shared/types/chat'
import { isPhoneDevice } from '@gugu/core/cloud/devices'
import { useToast, type ToastContextValue } from '@/components/toastContext'
import { useAuth } from '@/store/auth'
import { rendererLogger } from '@/lib/log'
import type { SessionpageSessionCreateResult, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { AppShowSessionDetail } from '@/session/shared/extensions/app-runtime-protocol'
import { useDevicesStore } from '@/store/devicesContext'
import { useBackLayer } from '@/components/ui/sheetStack'
import { navigateMobile, skipMobileTransition } from '../navigateMobile'
import { requestAlertPermissionOnce, useAgentWatchAlerts, useAgentWatchFocus } from './useAgentWatchAlerts'
import { rowOpens, useLiveDeviceSessions } from '@/session/shared/remote-sessions/session-directory'
import { ProjectsPage } from './ProjectsPage'
import { SessionTimelinePage } from '../../components/session-watch/SessionTimelinePage'
import '../../components/session-watch/agent-watch.css'
import '../../components/session-watch/phone-conversation.css'
import { PhoneAgentGrants } from '../local-agent/PhoneAgentGrants'
import { PhoneAgentActions } from '../local-agent/PhoneAgentActions'
import '@/i18n/registerMobileWorkspaceCatalog'

const log = rendererLogger('mobile/agent-watch')
// The composer thread (assistant-ui) loads when a new session is started, not with the projects tab.
const CreateSessionPage = lazy(() => import('./CreateSessionPage').then((m) => ({ default: m.CreateSessionPage })))

/**
 * 手机「项目」tab:项目页(根)→ 时间线,一条两层的栈;新建会话是从根页 + 推进去的一页。
 *
 * 它自己管标题与返回,所以在「我的」里是**顶掉** detail 那层壳来渲染的,
 * 不是套在 SettingsPanel 的 PaneHeader 之下 —— 套着会出现两个返回箭头,
 * 而其中一个会把人一路弹回「我的」,和这张页里的层级不是一回事。
 */
type AgentWatchRoute =
  /**
   * 根:账号名下所有机器上的项目与会话,一页(机器是项目分区的属性,#7199)。
   * `reveal` = 点名定位:一条打不开的行被 App 点名(gugu.showSession),落在它所在的分区、滚到它。
   */
  | { name: 'projects'; reveal?: { deviceId: string; sessionId: string } | { projectId: string } }
  /** `deviceId` = 会话所在的机器(跨机器的子会话在它自己那台上打开)。 */
  | { name: 'timeline'; deviceId: string; session: SessionpageSessionSummary; firstPrompt?: FirstPrompt; appKind?: string; draft?: { text: string }; innerSidebarEntry?: string }
  /** 新建任务(DESIGN 点击路径 4a):根页的 + 直接进来,项目与机器是页上带默认值的两行,❌ 先选机器。 */
  | { name: 'create' }

/** 看管订阅与「后台守着」常驻通知:挂在移动壳根上,切 tab 不拆。 */
export function AgentWatchRoot() {
  const { devices, phones = [] } = useDevicesStore()
  const all = [...devices, ...phones]
  useAgentWatchAlerts(all)
  return <><PhoneAgentGrants /><PhoneAgentActions /></>
}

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
  const devices = useMemo(() => [...new Map([...hosts, ...(phones ?? [])].map((one) => [one.device_id, one])).values()], [hosts, phones])
  const { toast } = useToast()
  const { routes, route, navigate, setRoute, goBack } =
    useAgentWatchNavigation({ active, onExit, onRouteChange, openRequest })
  // 项目页的滚动位置:进时间线再回来页面是重新挂的,滚回离开时的地方。
  const projectsScroll = useRef(0)

  // 订阅在 AgentWatchRoot;这里只读会话目录,并报正盯着的那条(它不弹横幅:页头状态词已经在说这件事)。
  const live = useLiveDeviceSessions()

  // 路由只存 deviceId,机器行每次从 store 现查:在线状态会实时翻转,
  // 存下 Device 快照就会停在进页那一帧(离线机器上线了,页面还说它离线)。
  const device: Device | undefined =
    'deviceId' in route ? devices.find((d) => d.device_id === route.deviceId) : undefined
  useAgentWatchRouteLifecycle({ active, device, route, routes, goBack, navigate, createRequest, createFromCurrentRoute })

  // 机器在名下消失了(被删 / 换账号)⇒ 退回列表。派生而不是在渲染里 setState:
  // 后者会先画出一帧指向不存在机器的页。
  if (route.name === 'timeline' && device) {
    // 路由里那份是点进来那一刻的快照;页头状态要跟着机器推来的那份走(与列表、提醒同一份读数)。
    const here = live[device.device_id]
    const liveSession = here?.cached ? undefined : here?.sessions.find((s) => s.conversationId === route.session.conversationId)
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
          onCreated={createdAgentWatchSession({ routes, navigate, onOpenGroupChat, toast, tWorkspace, tMessaging })}
        />
      </Suspense>
    )
  }

  return (
    <ProjectsPage
      scrollMemo={projectsScroll}
      reveal={route.name === 'projects' ? route.reveal : undefined}
      onCreate={() => setRoute({ name: 'create' })}
      onOpenSession={(deviceId, session) => {
        // 权限在**用户动作之后**要:点开一条会话 = 他确实要看管它。一进 App 就弹权限框
        // 多数人会直接拒掉,然后这个功能永远用不了。
        requestAlertPermissionOnce()
        setRoute({ name: 'timeline', deviceId, session })
      }}
    />
  )
}

type NavigateAgentWatch = (next: AgentWatchRoute[], direction: 'push' | 'pop' | 'replace') => void

function agentWatchRequestedRoute(openRequest: AppShowSessionDetail): AgentWatchRoute {
  if ('projectId' in openRequest) return { name: 'projects', reveal: openRequest }
  const { deviceId, session, tabKind, draft, innerSidebarEntry } = openRequest
  return rowOpens(session)
    ? { name: 'timeline', deviceId, session, innerSidebarEntry, ...(tabKind ? { appKind: tabKind } : {}), ...(draft ? { draft } : {}) }
    : { name: 'projects', reveal: { deviceId, sessionId: session.conversationId } }
}

function useAgentWatchNavigation({
  active, onExit, onRouteChange, openRequest,
}: Pick<AgentWatchPageProps, 'active' | 'onExit' | 'onRouteChange' | 'openRequest'>) {
  // 只记录实际走过的页。外部直达会话时,项目列表没有被访问,不能成为它的父页。
  const [navigation, setNavigation] = useState(() => ({ routes: [{ name: 'projects' }] as AgentWatchRoute[], request: openRequest }))
  const { routes, request: seenOpenRequest } = navigation
  // Consume an external destination before committing the newly visible layer. A passive
  // navigation would first expose Projects and capture it as the old view-transition page.
  if (openRequest && openRequest !== seenOpenRequest) {
    setNavigation({ request: openRequest, routes: [agentWatchRequestedRoute(openRequest)] })
  }
  const route = routes[routes.length - 1]!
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
    if (active) navigateMobile(update, direction)
    else update()
  }, [active, seenOpenRequest])
  const setRoute = useCallback((next: AgentWatchRoute) => navigate([...routes, next], 'push'), [navigate, routes])
  const goBack = useCallback(() => {
    if (routes.length > 1) navigate(routes.slice(0, -1), 'pop')
    else onExit()
  }, [navigate, routes, onExit])
  return { routes, route, navigate, setRoute, goBack }
}

function useAgentWatchRouteLifecycle({
  active, device, route, routes, goBack, navigate, createRequest, createFromCurrentRoute,
}: Pick<AgentWatchPageProps, 'active' | 'createRequest' | 'createFromCurrentRoute'> & {
  device: Device | undefined
  route: AgentWatchRoute
  routes: AgentWatchRoute[]
  goBack: () => void
  navigate: NavigateAgentWatch
}) {
  useAgentWatchFocus(active && device && route.name === 'timeline' ? { deviceId: route.deviceId, sessionId: route.session.conversationId } : null)
  // The fallback root must also restore the shell's bottom navigation and back stack.
  useEffect(() => {
    if ('deviceId' in route && !device) navigate([{ name: 'projects' }], 'replace')
  }, [route, device, navigate])

  // 「项目」tab 是手机壳返回栈里的一层(ui/sheetStack.ts):先在这张页的层级里往回退,退到根才离开这个 tab。
  useBackLayer(goBack, active)

  // 切走「项目」tab ⇒ 回到根页:相邻 tab 横滑过来看到的是这个 tab 的根(#6730),
  // 会话列表同步、时间线订阅与「正盯着」也不在屏外接着跑。
  useEffect(() => {
    if (!active && route.name !== 'projects') navigate([{ name: 'projects' }], 'replace')
  }, [active, route.name, navigate])

  // 只认「变了」:重挂时带着旧计数不能自己跳进去。
  const seenCreateRequest = useRef(createRequest)
  // 这一次新建派到哪个群里:只跟着外面那次请求来,退回项目页就清掉(项目页的 + 是不进群的新建)。
  useEffect(() => {
    if (createRequest === seenCreateRequest.current) return
    seenCreateRequest.current = createRequest
    // Keep visited pages as the return path. Reopening creation replaces its draft page.
    const parent = createFromCurrentRoute ? routes.filter((entry) => entry.name !== 'create') : []
    navigate([...parent, { name: 'create' }], 'push')
  }, [createRequest, navigate, createFromCurrentRoute, routes])
}

function createdAgentWatchSession({
  routes, navigate, onOpenGroupChat, toast, tWorkspace, tMessaging,
}: Pick<AgentWatchPageProps, 'onOpenGroupChat'> & {
  routes: AgentWatchRoute[]
  navigate: NavigateAgentWatch
  toast: ToastContextValue['toast']
  tWorkspace: TFunction<'mobileWorkspace'>
  tMessaging: TFunction<'messaging'>
}): ComponentProps<typeof CreateSessionPage>['onCreated'] {
  return (device, session, firstPrompt, result) => {
    const phone = isPhoneDevice(device)
    if (phone) reportAgentWatchGroupJoinFailure(device, session, result, { toast, tWorkspace, tMessaging })
    const groupId = phone ? result?.birthGroup?.chatId : undefined
    if (groupId && onOpenGroupChat && (!phone || result?.birthGroup?.status === 'joined' || result?.birthGroup?.status === 'pending_approval')) {
      if (phone && result?.birthGroup?.status === 'pending_approval') toast(tWorkspace('groupJoinPending'), 'success')
      navigate([{ name: 'projects' }], 'replace')
      onOpenGroupChat(groupId)
      return
    }
    navigate([...routes.slice(0, -1), { name: 'timeline', deviceId: device.device_id, session, firstPrompt }], 'replace')
  }
}

function reportAgentWatchGroupJoinFailure(
  device: Device,
  session: SessionpageSessionSummary,
  result: SessionpageSessionCreateResult | undefined,
  { toast, tWorkspace, tMessaging }: {
    toast: ToastContextValue['toast']
    tWorkspace: TFunction<'mobileWorkspace'>
    tMessaging: TFunction<'messaging'>
  },
) {
  if (result?.birthGroup?.status !== 'failed') return
  log.error({ deviceId: device.device_id, sessionId: session.conversationId, chatId: result.birthGroup.chatId, reason: result.birthGroup.error ?? null }, 'phone agent created but group join failed')
  // 认得出的拒绝(群满了、群已解散……)直接说原因;只有说不清的才用「暂时无法加入」。
  const denial = groupJoinDenialKey(result.birthGroup.error)
  if (denial) toast(tWorkspace('groupJoinDenied'), 'error', tMessaging(denial))
  else toast(tWorkspace('groupJoinFailed'), 'error', messageForUser(result.birthGroup.error))
}
