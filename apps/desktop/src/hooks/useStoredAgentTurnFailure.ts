import { useCallback, useEffect, useState } from 'react'
import { readStoredAgentTurnFailures, type StoredAgentTurnFailure, type StoredFailureScope } from '../lib/storedAgentTurnFailures'
import { readAgentTurnFailureDismissals, writeAgentTurnFailureDismissals, type AgentTurnFailureDismissals } from '../lib/agentTurnFailureDismissals'
import { subscribePrivateUserEventBus, unsubscribePrivateUserEventBus } from '../lib/realtimeChannel'
import { rendererLogger } from '../lib/log'
import { subscribeBackendRecovered } from '@gugu/core/cloud/backendReachability'
import { useAuth } from '../store/auth'
import { replica, useReplica } from '../lib/replica'

const log = rendererLogger('agent/stored-turn-failure')

/** Agents' persisted turn failures per scope and agent set. Signal tier; a failed read is retried with backoff (1 s … 30 s). */
const storedAgentTurnFailures = replica({
  name: 'storedAgentTurnFailures',
  scope: 'account',
  read: async (_owner: string, scopeKey: string, idsKey: string): Promise<StoredAgentTurnFailure[]> =>
    (await readStoredAgentTurnFailures(JSON.parse(scopeKey) as StoredFailureScope, idsKey.split(','))).failures,
  retry: true,
  retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 30_000),
  // Back in the app after having left (lib/foregroundReturn.ts): read again, ❌ on every focus (switching Gugu windows).
  refreshOnFocus: true,
})

function loadDismissals(userId: string | undefined): AgentTurnFailureDismissals {
  if (!userId) return {}
  try {
    return readAgentTurnFailureDismissals(userId)
  } catch (error) {
    // 读坏了就等于没关过：失败条再出现一次，原因进日志。
    log.error({ error: String(error) }, 'could not read dismissed agent turn failures')
    return {}
  }
}

const AGENT_DELIVER_CHANGED = 'agent_deliver_changed'

type ChangeDismissals = (change: (now: AgentTurnFailureDismissals) => AgentTurnFailureDismissals | null) => void

function useFailureDismissals(userId: string | undefined) {
  // 关掉记在本机存储里（按命令、按那一版），❌ 只记在组件里：切走再回来、重开 App 都还认得（owner 10-28 Codex 91）。
  const [dismissals, setDismissals] = useState<{ userId: string | undefined; value: AgentTurnFailureDismissals }>(() => ({ userId, value: loadDismissals(userId) }))
  const currentDismissals = dismissals.userId === userId ? dismissals.value : loadDismissals(userId)
  const changeDismissals = useCallback<ChangeDismissals>((change) => {
    if (!userId) return
    const next = change(loadDismissals(userId))
    if (!next) return
    try {
      writeAgentTurnFailureDismissals(userId, next)
    } catch (error) {
      log.error({ error: String(error) }, 'could not save dismissed agent turn failures')
    }
    setDismissals({ userId, value: next })
  }, [userId])
  return { currentDismissals, changeDismissals }
}

function deliveryOutcome(raw: unknown, where: StoredFailureScope, ids: string): { settled: string | null } | null {
  if (!raw || typeof raw !== 'object') return null
  const event = raw as Record<string, unknown>
  if (where !== 'any-chat' && (event.chat_id !== where.chatId || (event.thread_root_id || null) !== where.threadRootId)) return null
  if (typeof event.agent_user_id !== 'string' || (where === 'any-chat' && !ids.split(',').includes(event.agent_user_id))) return null
  return { settled: typeof event.id === 'string' && event.status !== 'error' ? event.id : null }
}

function subscribeStoredFailureUpdates(userId: string, scopeKey: string, ids: string, changeDismissals: ChangeDismissals) {
  const where = JSON.parse(scopeKey) as StoredFailureScope
  const refresh = () => { void storedAgentTurnFailures.refresh(scopeKey, ids) }
  // The first subscribed notice follows the mount's own read when one is unknown or on its way (❌ every open read twice);
  // later ones (resubscribed) read.
  let opened = true
  const subscribed = () => {
    const first = opened
    opened = false
    if (first && (storedAgentTurnFailures.peek(scopeKey, ids).state === 'unknown' || storedAgentTurnFailures.isFetching(scopeKey, ids))) return
    refresh()
  }
  const handle = subscribePrivateUserEventBus(userId, AGENT_DELIVER_CHANGED, (raw) => {
    const outcome = deliveryOutcome(raw, where, ids)
    if (!outcome) return
    const { settled } = outcome
    if (settled) changeDismissals((now) => {
      if (!(settled in now)) return null
      const rest = { ...now }
      delete rest[settled]
      return rest
    })
    refresh()
  }, { onSubscribed: subscribed })
  const stopRecovered = subscribeBackendRecovered(refresh) // the backend came back: read the failure rows again
  return () => {
    unsubscribePrivateUserEventBus(handle)
    stopRecovered()
  }
}

/** 宿主本机事件之外，从同一条命令的持久结果读失败；私有广播只提示失效，不广播错误原文。 */
export function useStoredAgentTurnFailure(scope: StoredFailureScope | null, agentIds: readonly string[]) {
  const { user } = useAuth()
  const userId = user?.id
  const ids = [...new Set(agentIds)].sort().join(',')
  const scopeKey = scope === null ? null : JSON.stringify(scope)
  const { currentDismissals, changeDismissals } = useFailureDismissals(userId)
  const asks = !!userId && scopeKey !== null && !!ids
  const reading = useReplica(storedAgentTurnFailures, asks ? [scopeKey, ids] : null)
  const read = reading.state === 'value' ? reading.value : null
  // A reading's failures that were dismissed before their revision was known: the dismissal now names that revision.
  useEffect(() => {
    if (!read) return
    changeDismissals((now) => {
      const pending = read.filter((row) => now[row.commandId]?.revision === null)
      return pending.length ? { ...now, ...Object.fromEntries(pending.map((row) => [row.commandId, { revision: row.revision, at: Date.now() }])) } : null
    })
  }, [read, changeDismissals])
  // Only the status is reread: a failed read never resends an agent's command.
  useEffect(() => {
    if (!asks) return
    return subscribeStoredFailureUpdates(userId, scopeKey, ids, changeDismissals)
  }, [asks, userId, scopeKey, ids, changeDismissals])

  const dismiss = useCallback((commandId: string) => {
    const revision = read?.find((row) => row.commandId === commandId)?.revision ?? null
    changeDismissals((now) => ({ ...now, [commandId]: { revision, at: Date.now() } }))
  }, [read, changeDismissals])
  return {
    // Not read yet (or unreadable, retried with backoff): no failure is shown — this is a notice, not a list.
    failure: read ? read.find((row) => currentDismissals[row.commandId]?.revision !== row.revision) ?? null : null,
    dismiss,
  }
}
