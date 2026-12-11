import { useMemo } from 'react'
import { hostNow } from '@/lib/devices/hostClocks'
import {
  collectBackgroundCommandRoster,
  collectSubagentRoster,
  type BackgroundCommandEntry,
  type SubagentRegistryEntry,
  type SubagentRosterEntry,
} from '@gugu/session-chat-ui/background-rosters'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { TimelineRuntime } from '@gugu/session-core/session-record/contract'
import { splitActiveTurn } from '@gugu/session-core/session-record/runtime-turn'
import { isSubagentDismissed } from '@renderer/features/sessions/view/subagent-dismissals'
import { useSessionMessages, type SessionTranslate } from '@renderer/localization/use-session-messages'
import { fetchBackgroundTasks } from './sessionpage-rpc'
import { replica, useReplica } from '@/lib/replica'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'

/** 名单还在时多久再问一次那台机器「哪些命令还活着」:命令跑完、进程没了都不会往时间线里写一行。 */
const BACKGROUND_TASKS_POLL_MS = 5000

type PhoneBackgroundTasks = {
  commands: BackgroundCommandEntry[]
  subagents: SubagentRosterEntry[]
  /** 那台电脑接得住停止(新版主机);老版本 = false,单子上不画停止键。 */
  canStop: boolean
}

/**
 * 手机看会话末尾那一句的两份名单(#638 搬到手机):与桌面消息列表末尾那一行同一对 `collect*Roster`,
 * 读的是手机手里这份时间线。正在进行的那一轮按 `splitActiveTurn` 认(运行时报了就是它报的那一轮)。
 * 命令名单再过一道运行时的筛子(#6582):旧轮里的命令可能随上一个进程没了,终态永远不会来。
 */
function backgroundTaskRosters(
  sessionId: string,
  turns: readonly TranscriptTurn[],
  runningCommandTaskIds: readonly string[] | null,
  /** The words for unnamed rows, in the language they are drawn in. */
  translate: SessionTranslate,
  /** Running subagents' own calls from the timeline (#2500); they are not inside the turns. */
  subagentSteps: readonly SubagentRegistryEntry[],
  activeTurnId: string | null | undefined,
  /** Now on the session machine's clock, which stamped the tasks (`@@@host-clock`). */
  now: number,
): { commands: BackgroundCommandEntry[]; subagents: SubagentRosterEntry[] } {
  const { settled: committed, active } = splitActiveTurn(turns, activeTurnId)
  const shown = <T extends { id: string }>(rows: T[]) => rows.filter((row) => !isSubagentDismissed(sessionId, row.id))
  return {
    commands: shown(collectBackgroundCommandRoster(committed, active, translate('transcript.backgroundCommand'), runningCommandTaskIds,
      subagentSteps.flatMap((entry) => entry.steps ?? []))),
    subagents: shown(collectSubagentRoster(committed, active, translate('transcript.subagent'), now, subagentSteps)),
  }
}

/**
 * Which of a session's background tasks its machine still runs, for a host whose timeline does not say
 * (`TimelineRuntime.backgroundCommandTaskIds`): polled while a candidate may be running.
 */
const sessionBackgroundTasks = replica({
  name: 'sessionBackgroundTasks',
  scope: 'account',
  networkMode: (_deviceId: string, _sessionId: string, local: boolean) => (local ? 'always' : 'online'),
  read: async (_owner: string, deviceId: string, sessionId: string, local: boolean): Promise<{ runningCommandTaskIds: string[] | null }> => {
    return local ? sessionTimelineClient(true).fetchBackgroundTasks!(deviceId, sessionId) : fetchBackgroundTasks(deviceId, sessionId)
  },
  fresh: 0,
  refreshEvery: BACKGROUND_TASKS_POLL_MS,
})

/**
 * `dismissals`:人按过 × 就加一,让名单重算(收起表是 mobx 的,React 这边不订它)。
 * `local`:问本机的运行时(本机会话),否则经 sessionpage RPC 问那台机器。
 * `runtime`:时间线带来的运行时读数;它报了在跑的命令就用它,不再去问。
 */
export function usePhoneBackgroundTasks(
  deviceId: string,
  sessionId: string,
  turns: readonly TranscriptTurn[],
  dismissals: number,
  enabled: boolean,
  subagentSteps: readonly SubagentRegistryEntry[],
  local = false,
  runtime: TimelineRuntime | null = null,
): PhoneBackgroundTasks {
  const { translate } = useSessionMessages()
  const activeTurnId = runtime?.activeTurnId
  // 先不筛地算一遍:有没有东西可能在跑,决定要不要去问那台机器。
  const candidates = useMemo(() => (enabled ? backgroundTaskRosters(sessionId, turns, null, translate, subagentSteps, activeTurnId, hostNow(local ? null : deviceId)) : { commands: [], subagents: [] }), [enabled, sessionId, turns, dismissals, subagentSteps, translate, activeTurnId, local, deviceId]) // eslint-disable-line react-hooks/exhaustive-deps -- dismissals re-reads the mobx dismissal set
  const told = runtime?.backgroundCommandTaskIds
  const asking = told === undefined && candidates.commands.length + candidates.subagents.length > 0
  const reading = useReplica(sessionBackgroundTasks, asking ? [deviceId, sessionId, local] : null)
  return useMemo(() => {
    if (told !== undefined) {
      if (candidates.commands.length + candidates.subagents.length === 0) return { commands: [], subagents: [], canStop: false }
      return { commands: candidates.commands.filter((entry) => told.includes(entry.taskId)), subagents: candidates.subagents, canStop: true }
    }
    if (!asking) return { commands: [], subagents: [], canStop: false }
    // Not answered yet, or that computer cannot tell: every candidate unfiltered, no stop key.
    if (reading.state !== 'value' || reading.error) return { commands: candidates.commands, subagents: candidates.subagents, canStop: false }
    const ids = reading.value.runningCommandTaskIds
    const commands = ids === null ? candidates.commands : candidates.commands.filter((entry) => ids.includes(entry.taskId))
    return { commands, subagents: candidates.subagents, canStop: true }
  }, [asking, candidates, reading, told])
}
