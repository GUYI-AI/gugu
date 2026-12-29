import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config'
import type { SubscriptionPayer } from '@gugu/session-core/agents/plugins'
import { agentAccountForm, type OfferedAgent } from '@shared/core/agents/agent-payload'
import { resolveAccountTarget } from '../agents-page/agent-account'
import { connectionAvailability, connectionDetails, harnessConnections } from './subscription-queries'
import { useReplica, useReplicaFetching } from '@/lib/replica'

/** Manages saved accounts for harnesses that declare account vaults or vendor keys. */
function useSubscriptionConnections(machine: string | null, agent: Pick<OfferedAgent, 'id' | 'capabilities'>) {
  return useReplica(harnessConnections, agentAccountForm(agent) !== null ? [machine, agent.id] : null)
}

/** 一个连接的登录读数与套餐。菜单里的行、菜单外的「重新登录」与「现有 CLI 配置」列不列,读的是同一份。 */
export function useConnectionDetails(machine: string | null, providerId: string, connectionId: string | undefined) {
  const details = useReplica(connectionDetails, connectionId !== undefined ? [machine, providerId, connectionId] : null)
  // Google's first tier probe starts a CLI. Its local saved sign-in can render the account while that finishes.
  const signIn = useReplica(connectionAvailability, providerId === 'antigravity' && connectionId !== undefined ? [machine, providerId, connectionId] : null)
  return details.state === 'unknown' && signIn.state === 'value' ? { ...signIn, value: { status: signIn.value, plan: null, planError: undefined } } : details
}

/** Whether that reading is being read again now: one that gave no answer the last time says nothing until it has. */
export function useConnectionRereading(machine: string | null, providerId: string, connectionId: string): boolean {
  return useReplicaFetching(connectionDetails, [machine, providerId, connectionId])
}

type ConnectionDetails = Extract<ReturnType<typeof useConnectionDetails>, { state: 'value' }>['value']

/** 读得出「谁在付钱」就说明这份配置真有东西(没登录、判不出都不算)。 */
const CONFIGURED_PAYERS: ReadonlySet<SubscriptionPayer> = new Set(['subscription', 'api-key', 'custom-endpoint'])

/**
 * 「现有 CLI 配置」真有东西:这台电脑上的 CLI 自己登上了,或读得出它配了谁付钱 ——
 * Pi 这类没有登录读数的家,靠的是后一条(它 `/login` 存下的凭据、导出的 Key)。读不出就是没有。
 */
export function nativeConfigured(details: ConnectionDetails | undefined): boolean {
  if (!details) return false
  if (details.status.kind === 'authenticated' || details.status.kind === 'unauthenticated' && details.status.reason === 'expired') return true
  return !!details.plan && CONFIGURED_PAYERS.has(details.plan.payer)
}

/**
 * 「订阅」里列不列 CLI 自己的那一份。Codex 的「订阅」是 ChatGPT 登录:`auth.json` 里是 API key(`auth_mode: apikey`)、
 * 或环境里导出了 `OPENAI_API_KEY` 的,是 API 连接,归「API」组,❌ 在这里再冒一条「已登录」;只有 ChatGPT 登录
 * (含登录已过期)才列。其余家照 `nativeConfigured`。
 */
function nativeListed(agentId: string, details: ConnectionDetails | undefined): boolean {
  if (!details || !nativeConfigured(details)) return false
  if (agentId !== 'codex') return true
  const { status, plan } = details
  if (status.kind === 'authenticated') return status.credentialKind !== 'api-key'
  if (status.kind === 'unauthenticated' && status.reason === 'expired') return true
  return plan?.payer === 'subscription'
}

/** 只能登它 CLI 自己那一份的家(没有连接可管)真登上时,那一份就是它唯一的连接。 */
const CLI_CONFIGURATION: HarnessConnection = { id: 'native', kind: 'native', name: '', current: true }

/**
 * 一家在「连接」里**真有的**那几条(owner 2026-11-12:「我其实这个 pi 也没配置过，但是你却让我选它的配置……
 * 所以默认应该没有啊，应该是添加连接呀」)。订阅页那一行、资源库详情的「连接」一节、新建任务与会话里打开的面板
 * 读的都是这一份。
 *
 * 「现有 CLI 配置」只在真有东西时列(`nativeConfigured`);读不出、还没读到都不列 —— ❌ 摆一个空的、还打着勾的
 * 占位。选不选它是另一回事:主进程那边没选别的连接时,会话照旧走它(底层不变)。
 *
 * 已保存的连接可以先显示。列表为空且原生状态还在读时，继续显示加载中。
 */
export function useListedConnections(
  machine: string | null,
  agent: Pick<OfferedAgent, 'id' | 'capabilities' | 'status'>
) {
  const form = agentAccountForm(agent)
  // 账号就是它 CLI 自己那一份(OpenCode、MiMo、Kilo、Copilot、Hermes…):Claude / Codex 的多账号不算在这里。
  const cliSignIn = !form?.accounts && resolveAccountTarget(agent) !== null
  const offered = form !== null || cliSignIn
  const connections = useSubscriptionConnections(machine, agent)
  const native = useConnectionDetails(machine, agent.id, offered ? 'native' : undefined)
  const configured = nativeListed(agent.id, native.state === 'value' ? native.value : undefined)
  const nativeRead = native.state !== 'unknown'
  // The native CLI can take longer to probe than the saved connection list.
  const saved = connections.state === 'value'
    ? connections.value.filter(connection => connection.id !== 'native' || configured)
    : undefined
  // Filter by id: the Antigravity host marks its native CLI connection as an account.
  let listed: HarnessConnection[] | undefined
  if (!offered) listed = []
  else if (form) listed = nativeRead || saved?.length ? saved : undefined
  else if (nativeRead) listed = configured ? [CLI_CONFIGURATION] : []
  return { listed, connections, native, nativeConfigured: configured, form, cliSignIn, offered }
}
