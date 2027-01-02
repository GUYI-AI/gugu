import { confirmConnectionSignIn } from '@renderer/lib/acp/auth-login-binding'
import { SubscriptionModelRows } from '@/components/settings/SubscriptionModelRows'
import { signInAccount } from '@/components/settings/sign-in-accounts'
import { metadataSeparator } from '@/i18n/format'
import { Unknown } from '@/components/ui/Unknown';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { ChevronDown, MoreHorizontal, Plus } from '@/lib/icons'
import { useMutation } from '@tanstack/react-query'
import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config'
import { type OfferedAgent } from '@shared/core/agents/agent-payload'
import { getAgentConfigRuntimeClient, type AgentConfigRuntimeRpcClient } from '@renderer/lib/agent-config/runtime-client'
import { onMachineEvent } from '@renderer/lib/ipc'
import { subscriptionSwitchProgressChannel } from '@shared/core/sessions/subscriptionSwitchEvents'
import { useSurfaceModal } from '@renderer/lib/modal/modal-surface'
import { Button } from '@renderer/lib/ui/button'
import { Input } from '@renderer/lib/ui/input'
import {
  Dialog,
  DialogContent,
  DialogContentArea,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/lib/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent
} from '@renderer/lib/ui/dropdown-menu'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { useLibraryHost } from '@renderer/features/library/library-host'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import { forceRefreshHarnessModelCatalog, removeSubscriptionFromModelCatalog } from '@renderer/lib/stores/use-harness-model-catalog'
import { harnessModelCredential } from '@renderer/lib/stores/agent-replicas'
import { resolveSignInMethod } from '../agents-page/agent-account'
import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { useAgentSignIn } from '../agents-page/use-agent-sign-in'
import { LinkSignIn } from '../agents-page/AgentSignInModal'
import { SubscriptionAuthPanel } from '../agents-page/SignInLinkBody'
import { dropIfNeverSignedIn } from './drop-unsigned-connection'
import { rendererLogger } from '@/lib/log'
import { notify } from '@/lib/notices'
import { refreshFailure, refreshTag } from '@/lib/replica'
import type { SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins'
import {
  ConnectionActionError,
  errorText,
  sessionsBusyOf,
  SUBSCRIPTIONS,
  useSubscriptionUsage
} from './subscription-queries'
import { NEARLY_USED_PERCENT, payerLine, planText, windowLabel } from './subscription-view'
import { nativeConfigured, useConnectionDetails, useListedConnections } from './listed-connections'
import { useActiveQuotaWindows } from '@/components/settings/subscription-quota-windows'
import { SwitchNoticeLine } from './SwitchNoticeLine'
import './subscriptions.css'

/**
 * 切换没成时给行摆的一句话。`gentle`=被拒而不是出错(有会话正在工作),不飘红。
 * `closeAndSwitch`:被拒时的出路 —— 一键把正在工作的会话也关掉、接着切(额度用完时它们本来也跑不下去)。
 * `progress`:点了之后正在关 —— 关完几个 / 一共几个;`null` = 主进程还没报第一次。
 */
export type SwitchNotice = {
  tone: 'gentle' | 'error'
  text: string
  closeAndSwitch?: () => void
  progress?: { closed: number; total: number } | null
}

/**
 * 「添加连接」里的「账号」是哪一种:
 *  · `connection` —— Claude / Codex:另起一个账号连接、各自登录(多账号);
 *  · `cli` —— 其余能在咕咕里登录的家:登它 CLI 自己那一份,登上后它就是「现有 CLI 配置」。
 */
type AccountMethod = 'connection' | 'cli' | null

function signInRemote(machine: string | null, host: ReturnType<typeof useLibraryHost>) {
  if (!machine) return null
  const deviceLabel = host.remote?.deviceId === machine ? host.remote.deviceLabel : remoteHostsStore.device(machine)?.label ?? machine
  return { deviceId: machine, deviceLabel }
}

type Listed = ReturnType<typeof useListedConnections>
type ConnectionAuth = Extract<ReturnType<typeof useConnectionDetails>, { state: 'value' }>['value']['status']

function canSignInAccount(status: ConnectionAuth | undefined) {
  return !(status?.kind === 'authenticated' && status.credentialKind === 'api-key')
}

function accountSignInLabel(status: ConnectionAuth | undefined) {
  return status?.kind === 'unauthenticated' && status.reason !== 'expired'
    ? 'subscriptions.connections.signIn' : 'subscriptions.connections.signInAgain'
}

/** A Gugu account has one Claude sign-in: once it has one, nothing adds another (the host refuses too). */
function hasClaudeSignIn(agentId: string, listed: Listed['listed'], native: Listed['native']): boolean {
  if (agentId !== 'claude') return false
  const status = native.state === 'value' ? native.value.status : undefined
  return !!listed?.length && status?.kind === 'authenticated' && status.credentialKind !== 'api-key'
}

function useSignInTargets({ agent, machine, host, form, native, cliSignIn, listed }:
  Pick<Listed, 'form' | 'native' | 'cliSignIn' | 'listed'> & { agent: OfferedAgent; machine: string | null; host: ReturnType<typeof useLibraryHost> }) {
  const method = resolveSignInMethod(agent.capabilities)
  // 账号连接(多个账号、各自登录)只有 Claude / Codex;其余家的账号就是它 CLI 自己那份登录(`cliSignIn`)。
  const canSignIn = !!form?.accounts && method?.kind === 'cli-login' && (!machine || !!method.headlessArgs)
  // 面板也从新建任务、会话里打开:CLI 自己那份登在连接所属的那台机器上,❌ 落到资源库正在看的那台。
  const remote = signInRemote(machine, host)
  const cli = useAgentSignIn(agent, { probe: false, remote })
  /**
   * CLI 自己的账号:现有 CLI 配置还没登上就给,❌ 对登好的再登一遍。
   * 正在用的是不是 API Key 不相干(owner 2026-11-12「要一直都在」):那一趟登录恒在原生环境里跑
   * (主进程 `harnessLoginConnectionId`),登的是 CLI 自己那份,选中的 key 不进去。
   */
  const cliAccount =
    cliSignIn &&
    !!cli.row?.canSignIn &&
    (native.state === 'value' ? native.value.status.kind : undefined) !== 'authenticated'
  const accountMethod: AccountMethod = canSignIn ? 'connection' : cliAccount ? 'cli' : null
  const vendorKeyMethod = form?.vendorKey === true
  const signedInToClaude = hasClaudeSignIn(agent.id, listed, native)
  const canAdd = !signedInToClaude && (accountMethod !== null || vendorKeyMethod)
  return { method, canSignIn, cli, accountMethod, vendorKeyMethod, canAdd, signedInToClaude }
}

function switchFeedback(action: { error: unknown; isPending: boolean; variables?: { kind: string; stopBusySessions?: true } },
  agent: OfferedAgent, translate: ReturnType<typeof useSessionMessages>['translate']) {
  // 跟最近一次动作走:新动作一开始 `action.error` 就清空,重叠的两次里先失败的那次不会把原因留下。
  const busy = sessionsBusyOf(action.error)
  // 点了「关掉并切换」到切完之间(等进程退出，最多几十秒):原地说正在做什么,❌ 那一行先空掉、像没反应。
  const closing = action.isPending && action.variables?.stopBusySessions === true
  const failure = closing
    ? translate('subscriptions.connections.closing', { provider: agent.name })
    : busy
      ? action.variables?.kind === 'reauthenticate'
        ? translate('subscriptions.connections.reauthenticationBusy', { count: busy.count })
        : translate('subscriptions.connections.busy', { count: busy.count, provider: agent.name })
      : action.error
        ? errorText(action.error)
        : null
  const tone = closing || busy ? 'gentle' : 'error'
  return { busy, closing, failure, tone } as const
}

/**
 * `onError` 把切换失败的原因交给行去摆(整行宽度);这里只管菜单与按钮,❌ 在窄的操作列里画长句。
 *
 * 只列真有东西的连接(`useListedConnections`)。一个都没有时只有「添加连接」,点了直接是表单,❌「切换连接 ▾」
 * 下拉里摆一个空的「现有 CLI 配置」(owner 2026-11-12)。表单依照各家的账号与厂商 Key 声明。
 */
export function SubscriptionConnections({
  agent,
  machine,
  onError,
  trigger,
  label,
  open: requestedOpen,
  onOpenChange,
  anchor,
  modelRows,
  modelAccount,
  signInRequested
}: {
  modelRows?: boolean
  /** Adding a plan: `started` once the person pressed Sign in (the dialog's step two); `onBack` returns to choosing. */
  modelAccount?: { onClose: () => void; queue: RefObject<Promise<void>>; started: boolean; onBack: () => void }
  /** A fresh object is created only by an explicit press on the transcript's expired-login action. */
  signInRequested?: object
  trigger?: ReactElement | null
  label?: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean, details?: { reason?: string; event?: Event }) => void
  anchor?: { getBoundingClientRect(): DOMRect }
  agent: OfferedAgent
  machine: string | null
  onError?: (notice: SwitchNotice | null) => void
}) {
  const { translate } = useSessionMessages()
  const [localOpen, setLocalOpen] = useState(false)
  // A plan chosen in the add-model dialog that got as far as asking for a link: its own sign-in landing is not a second one.
  const [planSignInBegan, setPlanSignInBegan] = useState(false)
  const open = requestedOpen ?? localOpen
  const setOpen = useCallback(
    (value: boolean, details?: { reason?: string; event?: Event }) => {
      setLocalOpen(value)
      onOpenChange?.(value, details)
    },
    [onOpenChange]
  )
  const [adding, setAdding] = useState(false)
  const showSignIn = useSurfaceModal('agentSignInModal')
  const host = useLibraryHost()
  // A failed read says so at once on every surface (a value already read stays, with the failure next to it).
  const { listed, connections, native, form, cliSignIn } = useListedConnections(machine, agent)
  const connectionsError = refreshFailure(connections)
  const nativeError = refreshFailure(native)
  const planRows = (() => {
    const nativeDetails = native.state === 'value' ? native.value : undefined
    const nativePayer = nativeDetails?.plan?.payer
    const nativeStatus = nativeDetails?.status
    const credentialKind = nativeStatus?.kind === 'authenticated' ? nativeStatus.credentialKind : undefined
    // Codex's verified ChatGPT login is independent of the model route's payer.
    // Other providers still support plan-only evidence when their auth status has no credential kind.
    const nativeHasPlan = credentialKind === 'subscription'
      || (nativeStatus?.kind === 'unauthenticated' && nativeStatus.reason === 'expired')
      || (agent.id !== 'codex' && credentialKind === undefined && nativePayer === 'subscription')
    return listed?.filter(connection => connection.id !== 'native' || nativeHasPlan)
  })()
  const empty = listed?.length === 0
  const changeOpen = (next: boolean, details?: { reason?: string; event?: Event }) => {
    if (next && empty) setAdding(true)
    else setOpen(next, details)
  }
  const { method, canSignIn, cli, accountMethod, vendorKeyMethod, canAdd, signedInToClaude } = useSignInTargets({
    agent, machine, host, form, native, cliSignIn, listed,
  })
  const refresh = () => {
    refreshTag(SUBSCRIPTIONS, machine, agent.id)
    void harnessModelCredential.refresh(undefined, agent.id)
  }
  const action = useMutation({
    mutationFn: async ({
      kind,
      id,
      stopBusySessions
    }: {
      kind: 'select' | 'remove' | 'refresh' | 'reauthenticate'
      id: string
      stopBusySessions?: true
    }) => {
      const client = await getAgentConfigRuntimeClient(machine)
      if (kind === 'reauthenticate') {
        const result = await client.createConnection({ providerId: agent.id, kind: 'account', reauthenticateConnectionId: id })
        if (!result.success) throw new ConnectionActionError(result.error)
        return result.data.id
      }
      if (kind === 'refresh') {
        const reading = await client.refreshAuthStatus({ providerId: agent.id, connectionId: id })
        if (!reading.success) throw new Error(errorText(reading.error))
      } else {
        const input: { providerId: string; connectionId: string } = {
          providerId: agent.id,
          connectionId: id
        }
        // 删当前连接也是一次切换(落回原生):被「有会话在忙」拒过后同样能「关掉并切换」。
        const command = stopBusySessions ? { ...input, stopBusySessions } : input
        const result =
          kind === 'select'
            ? await client.selectConnection(command)
            : await client.removeConnection(command)
        if (!result.success) throw new ConnectionActionError(result.error)
        if (kind === 'remove' && agent.id === 'codex') removeSubscriptionFromModelCatalog(machine, agent.id, id)
      }
      // Commit the connection first. Model refresh failure must not disguise a successful switch.
      refresh()
      setOpen(false)
      if (kind === 'select' || (kind === 'remove' && agent.id === 'codex') || (connections.state === 'value' && connections.value.some((c) => c.current && c.id === id))) {
        await forceRefreshHarnessModelCatalog(agent.id, 'acp', machine)
      }
    }
  })
  const rename = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const result = await (await getAgentConfigRuntimeClient(machine)).renameConnection({ providerId: agent.id, connectionId: id, name });
      if (!result.success) throw new Error(errorText(result.error));
      await refreshTag(SUBSCRIPTIONS, machine, agent.id);
    },
  });
  // `native` is the terminal's own login, signed in there; Claude's is the one a Gugu account signs in to here.
  const signsInHere = (connectionId: string) => connectionId !== 'native' || agent.id === 'claude'
  // 没有连接可管的家只有它 CLI 自己那一份:列着的就是正在用的,选它没有可切的。
  const select = (id: string) => {
    if (form) action.mutate({ kind: 'select', id })
  }
  // The CLI's own sign-in is removed like any account where its CLI can sign out; removing it signs the terminal out too.
  const signOut = method?.kind === 'cli-login' && !!method.logoutArgs
  const removable = (connection: HarnessConnection) => connection.kind !== 'native' || signOut
  const confirm = useSurfaceModal('confirmActionModal')
  const remove = ({ id, kind, terminal = agent.id === 'codex' }: HarnessConnection) => {
    if (kind !== 'native') return action.mutate({ kind: 'remove', id })
    // The host says whose sign-in this is; one from an earlier release does not, and there only Codex used the terminal's.
    confirm({
      title: translate(terminal ? 'subscriptions.connections.removeTerminalTitle' : 'subscriptions.connections.removeOwnCopyTitle', { agent: agent.name }),
      description: translate(terminal ? 'subscriptions.connections.removeTerminalBody' : 'subscriptions.connections.removeOwnCopyBody', { agent: agent.name }),
      confirmLabel: translate('customModels.remove'),
      onSuccess: () => action.mutate({ kind: 'remove', id }),
    })
  }
  const { busy, closing, failure, tone } = switchFeedback(action, agent, translate)
  const [progress, setProgress] = useState<{ closed: number; total: number } | null>(null)
  useEffect(() => {
    if (!closing) return
    return onMachineEvent(machine, subscriptionSwitchProgressChannel, (event) => {
      if (event.providerId === agent.id) setProgress({ closed: event.closed, total: event.total })
    })
  }, [closing, machine, agent.id])
  // 被拒的那次是切到哪个连接、还是删掉当前那个:「关掉并切换」原样再做一次。
  const { id: refusedId, kind: refusedKind } = (() => {
    const variables = action.variables
    return busy && (variables?.kind === 'select' || variables?.kind === 'remove') ? variables : { id: null, kind: null }
  })()
  const { mutate } = action
  const closeAndSwitch = useCallback(() => {
    if (!refusedId) return
    setProgress(null)
    mutate({ kind: refusedKind, id: refusedId, stopBusySessions: true })
  }, [refusedId, refusedKind, mutate])
  const notice = useMemo<SwitchNotice | null>(() => failure === null ? null : { tone, text: failure,
    ...(refusedId ? { closeAndSwitch } : {}), ...(closing ? { progress } : {}) }, [failure, tone, refusedId, closeAndSwitch, closing, progress])
  useEffect(() => { onError?.(notice) }, [notice, onError])
  const switchLine = notice?.text ? <SwitchNoticeLine notice={notice} /> : null
  /**
   * 从新建任务、会话里打开(`open` 由外面给):一个连接都没有就直接是「添加连接」表单,❌ 先弹一个只有
   * 「添加连接」一项的菜单。刚存好一把 API Key 回来重开菜单的那一下除外(列表还没重读完)。
   */
  const reopenedAfterSave = useRef(false)
  const wasRequested = useRef(false)
  const addWhenRead = useRef(false)
  const listedRead = listed !== undefined
  useEffect(() => {
    const opened = !!requestedOpen && !wasRequested.current
    wasRequested.current = !!requestedOpen
    if (opened) {
      addWhenRead.current = !reopenedAfterSave.current
      reopenedAfterSave.current = false
    }
    if (!requestedOpen) addWhenRead.current = false
    if (!addWhenRead.current || !listedRead) return
    addWhenRead.current = false
    if (!empty || !canAdd) return
    setAdding(true)
    setOpen(false)
  }, [requestedOpen, listedRead, empty, canAdd, setOpen])
  /** 刚加的账号连接窗口关了还没登上:这条没有用处,拿掉(见 `dropIfNeverSignedIn`)。失败只记日志 —— 留下一条就是原来的样子。 */
  const dropIfUnsigned = async (connectionId: string) => {
    try {
      const client = await getAgentConfigRuntimeClient(machine)
      await dropIfNeverSignedIn(client, { providerId: agent.id, connectionId })
    } catch (error) {
      rendererLogger('settings/subscriptions').warn({ error, providerId: agent.id }, 'unsigned connection not removed')
    } finally {
      refresh()
    }
  }
  /**
   * 当前是「没有」(落在原生、原生又不列)时,新加的那一条直接成为当前连接(owner 2026-11-12:刚加的 key 却还没用上)。
   * 走的就是切换那条路:有会话在忙照样被拒、给「关掉并切换」,连接已经加上、只是没切。已有当前真连接时不动它。
   * 面板(下拉)没有行可以摆那句拒绝:把菜单打开,拒绝写在菜单里。
   */
  const nothingCurrent = listed !== undefined && !listed.some((c) => c.current)
  const adopt = (connectionId: string) =>
    action.mutate(
      { kind: 'select', id: connectionId },
      {
        onError: () => {
          if (!onError) setOpen(true)
        }
      }
    )
  const signIn = (connectionId: string, fresh = false, adoptWhenSignedIn = false) => {
    if (!method || !canSignIn) return
    // The CLI's own login belongs to its terminal (the host refuses to sign it in here): signing in means adding an account.
    if (!signsInHere(connectionId)) {
      setOpen(false)
      setAdding(true)
      return
    }
    if (agent.id === 'codex' && !fresh && connectionId !== 'native') {
      action.mutate({ kind: 'reauthenticate', id: connectionId }, {
        onSuccess: (attempt) => { if (attempt) signIn(attempt, true) },
        onError: () => { if (!onError) setOpen(true) },
      })
      return
    }
    setOpen(false)
    const codexDraft = agent.id === 'codex' && fresh
    const remote = signInRemote(machine, host)
    const finished = () => {
      if (adoptWhenSignedIn && !codexDraft) adopt(connectionId)
      else action.mutate({ kind: 'refresh', id: connectionId }, {
        onSuccess: () => {
          if (codexDraft && adoptWhenSignedIn) adopt(connectionId)
          else if (agent.id === 'codex') void forceRefreshHarnessModelCatalog(agent.id, 'acp', machine)
        },
      })
    }
    showSignIn({
      providerId: agent.id,
      providerName: agent.name,
      connectionId,
      step: { methodId: method.id },
      ...(remote ? { remote: { ...remote, headless: true, command: agent.id } } : {}),
      onSuccess: finished,
      onClose: codexDraft ? () => {
        void getAgentConfigRuntimeClient(machine).then(async client => {
          const result = await client.cancelLogin({ providerId: agent.id, connectionId })
          if (result.success) await client.refreshAuthStatus({ providerId: agent.id, connectionId })
          refresh()
        }).catch(error => rendererLogger('settings/subscriptions').warn({ error, providerId: agent.id }, 'Codex sign-in cleanup failed'))
      // Claude's one sign-in is not a row made for this attempt: nothing to drop, and removing it would sign it out.
      } : fresh && agent.id !== 'claude' ? () => void dropIfUnsigned(connectionId) : () => action.mutate({ kind: 'refresh', id: connectionId })
    })
  }
  /** 「添加连接 → 账号」在只能登 CLI 自己那一份的家:就是从前那颗「登录」做的事,同一个登录窗口。 */
  const signInCli = () => {
    setAdding(false)
    setOpen(false)
    cli.openSignIn()
  }
  const signInAttempt = useRef<object | null>(null)
  useEffect(() => {
    if (!signInRequested || signInAttempt.current === signInRequested) return
    if (connectionsError || nativeError) {
      signInAttempt.current = signInRequested
      setOpen(true)
      return
    }
    if (!listedRead) return
    signInAttempt.current = signInRequested
    if (canSignIn) signIn(listed.find(connection => connection.current)?.id ?? 'native')
    else if (cliSignIn) signInCli()
    else setOpen(true)
  }, [signInRequested, listedRead, listed, connectionsError, nativeError, canSignIn, cliSignIn, signIn, signInCli, setOpen])
  const onCreated = (connection: HarnessConnection) => {
    refresh()
    setAdding(false)
    // 账号连接要登上才能用:登上那一刻再切;API Key 存好就能用,当场切。
    if (vendorKeyMethod) { if (nothingCurrent) adopt(connection.id) }
    else if (connection.kind === 'account') signIn(connection.id, true, nothingCurrent)
    // 已有当前连接:就地表单(订阅页那一行、资源库详情)收起就完,新的一条躺在列表里,❌ 自己把选择框弹开。
    // 面板(新建任务、会话里打开)的表单是从菜单里点出来的弹窗:存好回到那份菜单,新的一条在里面可选。
    else {
      reopenedAfterSave.current = true
      setOpen(true)
    }
  }
  const connectionForm = (
    <ConnectionForm
      agent={agent}
      machine={machine}
      account={accountMethod}
      vendorKey={vendorKeyMethod}
      onCreated={onCreated}
      onCliSignIn={signInCli}
      onLeave={() => setAdding(false)}
    />
  )
  // Account sign-in stays reachable even when a revoked token's file still reads as authenticated.
  const current = listed?.find((c) => c.current)
  const currentDetails = useConnectionDetails(machine, agent.id, current?.id)
  const currentStatus = currentDetails.state === 'value' ? currentDetails.value.status : undefined
  const currentSignIn = canSignIn && current && signsInHere(current.id) && canSignInAccount(currentStatus) && (
    <Button
      size="xs"
      variant="outline"
      disabled={action.isPending}
      data-testid={`subscription-sign-in-${agent.id}`}
      onClick={() => signIn(current.id)}
    >
      {translate(accountSignInLabel(currentStatus))}
    </Button>
  )
  const options = () =>
    listed?.map((connection) => (
      <ConnectionOption
        key={connection.id}
        connection={connection}
        agent={agent}
        machine={machine}
        busy={action.isPending}
        onSignIn={canSignIn && signsInHere(connection.id) ? () => signIn(connection.id) : undefined}
        onRemove={removable(connection) ? () => remove(connection) : undefined}
      />
    ))
  const renderPicker = () => (
        <DropdownMenu open={open} onOpenChange={changeOpen}>
          {/* 由别处的按钮打开(`trigger === null`:新建任务、会话、助理设置引导)也挂一个不显示的 Trigger。
              Base UI 1.6 的根菜单只从挂着的 Trigger 拿到自己在浮层树里的节点号;没有它,连接那一行的 ⋯ 子菜单一打开,
              根菜单就把它当「兄弟菜单」(`sibling-open`)整个关掉 —— ⋯ 里的登录、管理模型、移除都点不到。
              位置照旧跟 `anchor`,关掉后焦点照旧回到打开它的那个按钮。 */}
          {trigger === null && <DropdownMenuTrigger nativeButton={false} render={<span hidden />} />}
          {/* 「重新登录」与「切换连接」并排一行;操作列本身是竖排的,❌ 让它俩上下叠。 */}
          <div className="flex items-center gap-1">
            {trigger === undefined && currentSignIn}
            {trigger !== null && (canAdd || !empty) && (
              <DropdownMenuTrigger
                render={
                  trigger ?? (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={action.isPending}
                      data-testid={`subscription-switch-${agent.id}`}
                    />
                  )
                }
              >
                {label ??
                  (empty ? (
                    translate('subscriptions.connections.add')
                  ) : (
                    <>
                      {translate('subscriptions.connections.switch')}
                      <ChevronDown className="ml-1 size-3" />
                    </>
                  ))}
              </DropdownMenuTrigger>
            )}
          </div>
          <DropdownMenuContent align="end" anchor={anchor} className="subscription-connection-menu">
            {/* 与订阅页那一行同一句、同一个出路(被拒时「关掉并切换」)。 */}
            {!onError && switchLine && <div className="p-2">{switchLine}</div>}
            {listed === undefined && !connectionsError && <Unknown className="m-2 h-3 w-40" />}
            {connectionsError && (
              <p className="subscription-error p-2" role="alert">
                {errorText(connectionsError)}
              </p>
            )}
            <DropdownMenuRadioGroup value={current?.id ?? ''} onValueChange={select}>
              {open && options()}
            </DropdownMenuRadioGroup>
            {canAdd && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="subscription-add-connection"
                  onClick={() => {
                    setOpen(false)
                    setAdding(true)
                  }}
                >
                  <Plus className="size-4" />
                  {translate('subscriptions.connections.add')}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
  )
  const modelReadError = connectionsError || nativeError
  const renderRows = () => modelRows ? <SubscriptionModelRows notice={switchLine ?? undefined} agent={agent} machine={machine} connections={planRows} busy={action.isPending || rename.isPending}
        onSignIn={id => signIn(id)} onRemove={remove} removable={removable} onSelect={select} onRename={(id, name) => rename.mutateAsync({ id, name })}
        onRetry={refresh} error={modelReadError ? translate('customModels.connectionsReadFailed', { provider: agent.name }) : null} /> : modelAccount && signedInToClaude && !planSignInBegan ? (
          <p className="gg-plan-auth-hint" role="status">{translate('subscriptions.connections.claudeOnlyOne')}</p>
        ) : modelAccount ? (
          <ModelPlanSignIn agent={agent} remote={signInRemote(machine, host)} methodId={canSignIn ? method?.id : undefined}
            queue={modelAccount.queue} onClose={modelAccount.onClose} started={modelAccount.started} onBack={modelAccount.onBack}
            prepare={async () => {
              setPlanSignInBegan(true)
              const client = await getAgentConfigRuntimeClient(machine)
              const { id } = await createAccountConnection(client, agent.id)
              const target = { providerId: agent.id, connectionId: id }
              const stop = async () => {
                const result = await client.cancelLogin(target)
                if (!result.success) throw new ConnectionActionError(result.error)
              }
              return {
                connectionId: id,
                confirm: async () => {
                  // The host settles a Codex draft (including account deduplication) during this read.
                  const status = await confirmConnectionSignIn(client, target)
                  await stop().catch(error => rendererLogger('settings/subscriptions').warn({ error, providerId: agent.id }, 'confirmed login did not stop'))
                  // The same account as the CLI's own login is merged into that row: say so, or the sign-in looks lost.
                  const nativeStatus = native.state === 'value' ? native.value.status : undefined
                  if (status.account && nativeStatus?.kind === 'authenticated' && nativeStatus.account === status.account) {
                    notify({ tier: 'info', title: translate('subscriptions.connections.mergedIntoExisting', { product: signInAccount(agent.id).product }) })
                  }
                  refresh()
                  if (nothingCurrent) adopt(id)
                  else if (agent.id === 'codex') void forceRefreshHarnessModelCatalog(agent.id, 'acp', machine)
                },
                cancel: async (started: boolean) => {
                  try {
                    await stop()
                    if (agent.id === 'codex' || agent.id === 'claude') return
                    if (started) await dropIfNeverSignedIn(client, target)
                    else {
                      const result = await client.removeConnection(target)
                      if (!result.success) throw new ConnectionActionError(result.error)
                    }
                  } finally {
                    refresh()
                  }
                },
              }
            }} />
        ) : renderPicker()
  return (
    <>
      {renderRows()}
      <Dialog open={adding && canAdd} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {translate('subscriptions.connections.addTitle', { provider: agent.name })}
            </DialogTitle>
          </DialogHeader>
          <DialogContentArea className="pb-5">{connectionForm}</DialogContentArea>
        </DialogContent>
      </Dialog>
    </>
  )
}

type ModelPlanSignInProps = {
  agent: OfferedAgent
  remote: ReturnType<typeof signInRemote>
  methodId?: string
  queue: RefObject<Promise<void>>
  onClose: () => void
  started: boolean
  onBack: () => void
  prepare: NonNullable<Parameters<typeof LinkSignIn>[0]['inline']>['prepare']
}

function ModelPlanSignIn({ agent, remote, methodId, queue, onClose, started, onBack, prepare }: ModelPlanSignInProps) {
  const { translate } = useSessionMessages()
  const [device, setDevice] = useState(true)
  const [cancelled, setCancelled] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const codex = agent.id === 'codex'
  const mode = codex && (remote || device) ? 'device' : agent.id === 'claude' ? 'code' : 'callback'
  const retry = () => {
    setCancelled(false)
    setAttempt(previous => previous + 1)
  }
  if (!methodId) return <p className="gg-plan-auth-hint" role="status">{translate('customModels.accountUnavailable')}</p>
  return <div className="gg-plan-auth-flow">
    {codex && <fieldset className="gg-plan-modes">
      <legend>{translate('customModels.authorization.method')}</legend>
      <div>
        <label>
          <input type="radio" name="codex-plan-login" checked={mode === 'device'} onChange={() => { setDevice(true); retry() }} />
          {translate('customModels.authorization.device')}
        </label>
        <label>
          <input type="radio" name="codex-plan-login" checked={mode === 'callback'} disabled={!!remote} onChange={() => { setDevice(false); retry() }} />
          {translate('customModels.authorization.browser')}
        </label>
      </div>
      {remote && <p className="gg-plan-auth-hint">{translate('customModels.authorization.remote')}</p>}
    </fieldset>}
    {/* ❌ Sign in as the plan is chosen: only the person's Sign in (the dialog's step two) asks for a link. */}
    {!started ? null : cancelled
      ? <SubscriptionAuthPanel phase="failed" mode={mode} onClose={onClose} onCancel={onClose} onRetry={retry} />
      : <LinkSignIn key={attempt} providerId={agent.id} providerName={agent.name} methodId={methodId}
          remote={remote ? { ...remote, headless: true, command: agent.id } : undefined}
          onClose={onClose} onSuccess={onClose} inline={{ mode, queue, prepare, onBack, onCancel: () => setCancelled(true), onRetry: retry }} />}
  </div>
}

async function createAccountConnection(client: AgentConfigRuntimeRpcClient, providerId: string, fields?: { name?: string; apiKey?: string }): Promise<HarnessConnection> {
  const result = await client.createConnection({ providerId, kind: 'account', ...fields })
  if (!result.success) throw new ConnectionActionError(result.error)
  return result.data
}

function connectionChoiceDisabled(busy: boolean, reading: ReturnType<typeof useConnectionDetails>,
  connection: HarnessConnection, status: ConnectionAuth | undefined) {
  return busy || reading.state === 'unknown' || (connection.kind === 'account' && status?.kind !== 'authenticated')
}

function ConnectionOption({
  connection,
  agent,
  machine,
  busy,
  onRemove,
  onSignIn
}: {
  connection: HarnessConnection
  agent: OfferedAgent
  machine: string | null
  busy: boolean
  onRemove?: () => void
  onSignIn?: () => void
}) {
  const { translate } = useSessionMessages()
  const reading = useConnectionDetails(machine, agent.id, connection.id)
  const details = reading.state === 'value' ? reading.value : undefined
  const detailsError = refreshFailure(reading)
  // 不切过去也看得到这个号还剩多少(10-30 owner):按连接读，与「订阅」行同一把键、同一份读数。
  // 没登录的号没有额度可读;API key 的余量只在厂商后台。
  const usage = useSubscriptionUsage(machine, agent.id, connection.id, details?.status.kind === 'authenticated',
    details?.status.kind === 'authenticated' ? details.status.account : undefined)
  const windows = useActiveQuotaWindows(usage.state === 'value' && usage.value.kind === 'windows' ? usage.value.windows : [])
  const quota = remainingLine(windows, translate)
  const nearlyUsed = windows.some((window) => window.usedPercent >= NEARLY_USED_PERCENT)
  const status = details?.status
  const canSignIn = !!onSignIn && canSignInAccount(status)
  const signInLabel = translate(accountSignInLabel(status))
  const name =
    connection.kind === 'native' ? translate('subscriptions.connections.existing') : connection.name || agent.name
  const description = (() => {
    const plan = details?.plan
    return status?.kind === 'authenticated' && status.account
        ? status.account
        : // 「现有 CLI 配置」写它登的是谁、谁在付钱(Pi 这类没有账号读数的家靠这一条)。
          connection.kind === 'native' && plan && nativeConfigured(details)
          ? payerLine(plan, translate, false)
          : status?.kind === 'unauthenticated'
            ? translate(
                status.reason === 'expired'
                  ? 'subscriptions.connections.expired'
                  : 'subscriptions.connections.signedOut'
              )
            : reading.state === 'unknown'
              ? <Unknown className="w-28" />
              : translate('subscriptions.connections.account')
  })()
  const options = (
    <>
      {canSignIn && (
        <DropdownMenuItem disabled={busy} onClick={onSignIn}>
          {signInLabel}
        </DropdownMenuItem>
      )}
      {onRemove && <DropdownMenuItem disabled={busy} variant="destructive" onClick={onRemove}>
        {translate('subscriptions.connections.remove')}
      </DropdownMenuItem>}
    </>
  )
  const choiceContents = () => (
        <span>
          <span className="subscription-connection-name">
            {name}
            {details?.plan?.plan && (
              <span className="subscription-plan-badge">{planText(details.plan)}</span>
            )}
          </span>
          <span className="subscription-connection-description block">{description}</span>
          {quota && (
            <span
              className="subscription-connection-quota block"
              data-testid={`connection-quota-${connection.id}`}
              data-warning={nearlyUsed || undefined}
            >
              {quota}
            </span>
          )}
          {detailsError && (
            <span className="subscription-error block">{errorText(detailsError)}</span>
          )}
        </span>
  )
  return (
    <div className="subscription-connection-option" data-testid={`connection-${connection.id}`}>
      {/* A refused menu switch stays open; a committed switch closes it itself. */}
      <DropdownMenuRadioItem
        closeOnClick={false}
        value={connection.id}
        data-testid={`connection-use-${connection.id}`}
        disabled={connectionChoiceDisabled(busy, reading, connection, status)}
        className="subscription-connection-choice"
      >
        {choiceContents()}
      </DropdownMenuRadioItem>
      {/* 当前连接也能删(落回原生);CLI 自己那一份能删 = 它的 CLI 能登出。 */}
      {(onRemove || canSignIn) &&
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              aria-label={translate('subscriptions.connections.options', { name })}
              className="subscription-connection-options"
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {options}
            </DropdownMenuSubContent>
          </DropdownMenuSub>}
    </div>
  )
}

/** 「5 小时剩余 29% · 每周剩余 50%」—— 与「订阅」行的额度条同一种算法，只是压成一行。 */
function remainingLine(
  windows: readonly SubscriptionUsageWindow[],
  translate: ReturnType<typeof useSessionMessages>['translate']
): string {
  const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
  return windows
    .map(
      (window) =>
        `${translate('subscriptions.remaining', { window: windowLabel(window, translate) })} ${percent.format(100 - Math.min(100, Math.max(0, window.usedPercent)))}%`
    )
    .join(metadataSeparator())
}

function ConnectionForm({ agent, machine, account, vendorKey, onCreated, onCliSignIn, onLeave }: {
  agent: OfferedAgent
  machine: string | null
  account: AccountMethod
  vendorKey: boolean
  onCreated: (connection: HarnessConnection) => void
  onCliSignIn: () => void
  onLeave?: () => void
}) {
  const { translate } = useSessionMessages()
  const cliAccount = account === 'cli' && !vendorKey
  const create = useMutation({
    mutationFn: async (element?: HTMLFormElement) => {
      const data = element ? new FormData(element) : new FormData()
      const connection = await createAccountConnection(await getAgentConfigRuntimeClient(machine), agent.id, {
        name: String(data.get('name') ?? '').trim() || undefined,
        ...(vendorKey ? { apiKey: String(data.get('apiKey') ?? '').trim() } : {}),
      })
      element?.reset()
      return connection
    },
    onSuccess: onCreated,
  })
  return <form className="subscription-connection-form" onSubmit={(event) => {
    event.preventDefault()
    if (cliAccount) onCliSignIn()
    else create.mutate(event.currentTarget)
  }}>
    {vendorKey ? <label>API Key<Input name="apiKey" type="password" required autoComplete="off" spellCheck={false} /></label>
      : <p className="subscription-connection-description">{cliAccount
        ? translate('subscriptions.connections.cliAccountHint', { provider: agent.name })
        : translate('subscriptions.connections.accountHint')}</p>}
    {/* Keys and addresses for any harness that speaks a model protocol live in Settings → Models, not in this account form. */}
    {!vendorKey && !!agent.capabilities.modelProtocols?.length && <Button type="button" variant="link" className="h-auto self-start p-0"
      onClick={() => { onLeave?.(); openShellSettings('model') }}>{translate('customModels.moved')}</Button>}
    {!cliAccount && <>
      <label>{translate('subscriptions.connections.remark')}<Input name="name" maxLength={80} placeholder={translate('subscriptions.connections.remarkPlaceholder')} /></label>
      <p className="subscription-connection-description">{translate('subscriptions.connections.private')}</p>
    </>}
    {create.error && <p className="subscription-error" role="alert">{errorText(create.error)}</p>}
    <DialogFooter className="p-0">
      {vendorKey && account === 'cli' && <Button type="button" variant="outline" disabled={create.isPending} onClick={onCliSignIn}>{translate('subscriptions.connections.signIn')}</Button>}
      <Button type="submit" disabled={create.isPending}>{create.isPending
        ? translate('subscriptions.connections.saving') : vendorKey
          ? translate('subscriptions.connections.save') : cliAccount
            ? translate('subscriptions.connections.signIn') : translate('subscriptions.connections.addAndSignIn')}</Button>
    </DialogFooter>
  </form>
}
