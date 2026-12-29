import { checkpointEmdashPlatformSession } from '@main/core/acp/emdash-platform-injector'
import { agentHookService } from '@main/core/agent-hooks/agent-hook-service'
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer'
import { projectEvents } from '@main/core/projects/project-events'
import { log } from '@main/lib/logger'
import type { AgentEvent } from '@shared/core/agents/agentEvents'
import type { LifeStatus, LifeView } from '@shared/core/sessions/session-life'
import type { AgentStatusChange, SessionScope } from '@shared/core/sessions/sessionEvents'
import { sessionEvents } from './session-events'
import { sessionLife } from './session-life'
import { isLifeSession } from './session-pending'

let appAgentFeedInstalled = false
/**
 * Feeds「这个 agent 动了」to open extension surfaces.
 *
 * Every event type is forwarded:
 * an extension asked to be told when agents change state, and「开始生成」is a
 * change even though nobody is blocked on a human. The bridge coalesces the
 * burst and filters by each surface's declared scope, so forwarding freely here
 * is cheap and is the only place that cannot wrongly narrow the answer.
 *
 * Channel warning: ❌ events.on(...) —— 那条是
 * main→renderer 单向发的,main 侧监听器永不触发。
 */
export function installAppAgentChangeFeed(heardAgentEvent: (event: AgentEvent) => void, notifyAppAgentsChanged: (sessionId: string) => void): void {
  if (appAgentFeedInstalled) return
  appAgentFeedInstalled = true
  agentHookService.on('agent:event', (event) => {
    // 先记下它停下时 hook 给的那句(readAgentHistory 补记录还没追上的回答),再告诉 App:App 一听到就会去读。
    heardAgentEvent(event)
    notifyAppAgentsChanged(event.sessionId)
  })
  // 状态也会不经事件总线就变(打断、退出、provider 门、出生、重开):写入者的每一次输出同样算「动了」。
  agentStatusWriter.on('agent:status', ({ sessionId }) => notifyAppAgentsChanged(sessionId))
}

let platformCheckpointFeedInstalled = false
export function installPlatformCheckpointFeed(): void {
  if (platformCheckpointFeedInstalled) return
  platformCheckpointFeedInstalled = true
  agentHookService.on('agent:event', (event) => {
    if (event.type === 'stop' || event.type === 'error') {
      void checkpointEmdashPlatformSession(event.sessionId)
    }
  })
}

/**
 * spec agent-status-writer —— 宿主读会话页 agent 状态只经这一个口:状态写入者写下之后的那份输出(按 agent 的流、
 * 手机列表推送都订它)。❌ 另起一条「事件 → 状态」的推导:两份推导迟早会给出两个答案。返回退订函数。
 */
export function onAgentStatus(cb: (change: AgentStatusChange) => void): () => void {
  return agentStatusWriter.on('agent:status', cb)
}

/** 启动 / 重连时的对账:每条会话此刻的读数(与写入者第一次触及它时得到的同一个)。 */
export function agentStatusSnapshot(): Promise<AgentStatusChange[]> {
  return agentStatusWriter.snapshot()
}

const lifeViewSubscribers = new Set<(view: LifeView) => void>()

export function publishSessionLifeView(view: LifeView): void {
  if (view.hold === 'start-failed' && view.failure) {
    void agentStatusWriter.settleFailedStart(view.sessionId, view.failure.message).catch(error =>
      log.error('Could not settle a failed session start', { sessionId: view.sessionId, error: String(error) }))
  }
  for (const cb of lifeViewSubscribers) cb(view)
}

/** Host-side readers of every session-life transition (`events` only reaches renderers). Returns the unsubscribe. */
export function onSessionLifeView(cb: (view: LifeView) => void): () => void {
  lifeViewSubscribers.add(cb)
  return () => void lifeViewSubscribers.delete(cb)
}

/** A session's current LifeView; null = session-life does not own it (terminal legs). */
export function sessionLifeStatusOf(sessionId: string): LifeStatus | null {
  return isLifeSession(sessionId) ? sessionLife().status(sessionId) : null
}

const sessionsGoneSubscribers = new Set<(scope: SessionScope) => void>()

/** 会话不在了(删除、归档、随任务 / 项目一起走)。写入者与宿主按 agent 的流都据此回收。 */
export function onSessionsGone(cb: (scope: SessionScope) => void): () => void {
  sessionsGoneSubscribers.add(cb)
  return () => void sessionsGoneSubscribers.delete(cb)
}

function announceSessionsGone(scope: SessionScope): void {
  for (const cb of sessionsGoneSubscribers) {
    try {
      cb(scope)
    } catch (err) {
      log.warn('sessions-gone subscriber threw', { error: String(err) })
    }
  }
}

let sessionsGoneFeedInstalled = false
export function installSessionsGoneFeed(): void {
  if (sessionsGoneFeedInstalled) return
  sessionsGoneFeedInstalled = true
  // 与 onEmdashSessionpageArchivalTrigger 同一个防护:打包产物里 lazy 段的单例可能还没求值,一条订阅失败不能带崩后端。
  const sub = (label: string, attach: () => void): void => {
    try {
      attach()
    } catch (error) {
      log.error(`[sessionpage] 订阅 ${label} 失败 —— 这一类会话消失的回收会缺失`, error)
    }
  }
  sub('session:archived', () =>
    sessionEvents.on('session:archived', (sessionId) => announceSessionsGone({ sessionId }))
  )
  sub('project:deleted', () =>
    projectEvents.on('project:deleted', (projectId) => announceSessionsGone({ projectId }))
  )
}
