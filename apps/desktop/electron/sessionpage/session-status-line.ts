import type { RuntimeAuthProvider } from '@gugu/core'
import { requireRuntimeAuth } from '@gugu/core'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { sliceWholeCharacters } from '@gugu/core/shared/unicodeSlice'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { EditionStatusLines } from '@gugu/edition-api/contract/main'
import { edition } from '@gugu/edition/main'
import { createLogger } from '../lib/logger'
import { callUtilityModel } from '../platform-utility-model'
import { createSessionStatusLines, type OwnSenders, type SessionStatusLineDeps } from '../session-status-line'
import { agentStatusFeed } from './agent-status-feed'
import { loadSessionpageCanonicalAgentIdentities } from './sessionpage-agent-identity'
import { firstHeard, nameGivenBy, redactForStatus, type Heard } from '@shared/core/sessions/session-status-line'
import { appSettingsService, knownSessionName, readSessionRow, sessionEvents, sessionHostLocale } from './host-api/session-state'

const log = createLogger('session-status-line')

/** 签票时报的「引擎」:账本上认得出这张票是写这一句签的。 */
const STATUS_ENGINE_ID = 'gugu-session-status'
const MODEL_TIMEOUT_MS = 30_000
const PUBLISH_TIMEOUT_MS = 15_000
/** 时间线一直在动时,最多这么久读一次。 */
const READ_COALESCE_MS = 3_000
/** 后端收的标题上限。 */
const TITLE_CHARS = 200

let readers = 0

/**
 * 订阅这条会话的时间线(换记录、记录晚到都由订阅自己跟),一有改动就读最新的几轮。返回停止。
 */
function followTimeline(sessionId: string, read: (turns: readonly TranscriptTurn[]) => void): () => void {
  const subscriptionId = `${STATUS_ENGINE_ID}:${++readers}`
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let leave = () => {}
  const run = (work: () => Promise<void>) => {
    void work().catch((error: unknown) => log.warn({ sessionId, err: error }, 'session status: could not read the timeline'))
  }
  const readNow = async (): Promise<void> => {
    // Loaded on first use, like the other host readers of the timeline service.
    const { acquire, release } = await import('@main/core/session-timeline/timeline-entries')
    const opened = await acquire(sessionId)
    if (!opened.ok) return
    try {
      const snapshot = await opened.value.timeline.getSnapshot({ limit: 3 })
      if (!stopped) read(snapshot.turns)
    } finally {
      release(opened.value)
    }
  }
  const later = () => {
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = null
      run(readNow)
    }, READ_COALESCE_MS)
    timer.unref?.()
  }
  run(async () => {
    const { subscribe, unsubscribe } = await import('@main/core/session-timeline/subscriptions')
    if (stopped) return
    leave = () => unsubscribe(subscriptionId)
    const opened = await subscribe(
      { conversationId: sessionId, subscriptionId, cursor: null },
      ({ result }) => {
        if (!result.ok || result.batch.turns.length) later()
      },
      ({ error }) => log.warn({ sessionId, error }, 'session status: the timeline stopped'),
    )
    if (!opened.ok) log.warn({ sessionId, error: opened.error }, 'session status: could not follow the timeline')
    else if (!stopped) await readNow()
  })
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    leave()
  }
}

/** 从记录开头往后读,找第一条消息;记录还没有、还没有消息 = null;开头已经读不到 = 认不出是谁的。 */
async function firstMessage(sessionId: string): Promise<Heard | null> {
  const { readTurnPages } = await import('@main/core/session-timeline/service')
  let first: Heard | null = null
  let atStart = true
  await readTurnPages(sessionId, (turns) => {
    if (!turns.length) return true
    if (atStart && turns[0]!.seq !== 0) {
      first = { from: null, words: null }
      return false
    }
    atStart = false
    first = firstHeard(turns)
    return !first
  }, { record: true, slim: true })
  return first
}

/** 主人本人和主人名下的智能体;查不到的一律当别人。自己会话直发来的不用查,见 `readStatusActivity`。 */
async function ownSenders(auth: { accessToken: string; userId: string }, senders: readonly string[]): Promise<OwnSenders> {
  const own = new Set<string>()
  let complete = true
  const agents: string[] = []
  for (const sender of senders) {
    if (!sender.startsWith('user:')) continue
    const id = sender.slice('user:'.length)
    if (id === auth.userId) own.add(sender)
    else agents.push(id)
  }
  if (agents.length) {
    try {
      // Only this account's agents come back.
      for (const agent of await loadSessionpageCanonicalAgentIdentities(auth, agents)) own.add(`user:${agent.id}`)
    } catch (error) {
      complete = false
      log.warn({ err: error }, 'session status: could not tell whose agents sent a message')
    }
  }
  return { ids: own, complete }
}

function sessionStatusLineDeps(
  statusLines: EditionStatusLines,
  desktopAuthProvider: () => RuntimeAuthProvider | null,
): SessionStatusLineDeps {
  return {
    wanted: async () => {
      const auth = await desktopAuthProvider()?.getAuth()
      return !!auth && statusLines.wanted(auth.accessToken)
    },
    model: async () => (await appSettingsService.get('sessions')).statusModel,
    english: () => !sessionHostLocale().startsWith('zh'),
    own: async (senders) => {
      const auth = await desktopAuthProvider()?.getAuth()
      return auth ? ownSenders(auth, senders) : { ids: new Set<string>(), complete: false }
    },
    follow: followTimeline,
    name: (sessionId) => {
      const row = readSessionRow(sessionId)
      const name = row && knownSessionName(row)
      const by = name ? nameGivenBy(name, row.config?.givenName) : null
      return name && by ? { name, by } : null
    },
    opener: firstMessage,
    generate: async (input) => {
      const authProvider = desktopAuthProvider()
      if (!authProvider) return { outcome: 'signed-out' }
      return callUtilityModel({
        ...input,
        authProvider,
        engineId: STATUS_ENGINE_ID,
        timeoutMs: MODEL_TIMEOUT_MS,
        log,
        label: 'session status',
        kept: '',
      })
    },
    publish: async (agentUserId, title, line) => {
      const authProvider = desktopAuthProvider()
      if (!authProvider) return
      await statusLines.publish({
        supabaseUrl: getSupabaseUrl(),
        anonKey: getSupabaseAnonKey(),
        auth: await requireRuntimeAuth(authProvider, 'session status'),
        agentUserId,
        title: title === null ? null : sliceWholeCharacters(redactForStatus(title), 0, TITLE_CHARS) || null,
        line,
        signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
      })
    },
  }
}

/** 按 agent 的状态流跟着干活中的会话,给 edition 要的账号写「在干什么」的那一句。 */
export function installSessionStatusLines(desktopAuthProvider: () => RuntimeAuthProvider | null): void {
  if (!edition.statusLines) return
  const lines = createSessionStatusLines(sessionStatusLineDeps(edition.statusLines, desktopAuthProvider))
  agentStatusFeed.subscribe((agentUserId, entry, previous) => {
    const bound = entry ?? previous
    if (!bound) return
    const status = entry?.reading?.status
    lines.observe(agentUserId, bound.sessionId, status === 'working' || status === 'needs_user')
  })
  sessionEvents.on('session:renamed', (sessionId) => lines.renamed(sessionId))
  appSettingsService.onChange((key) => {
    if (key !== 'sessions') return
    void lines.settingsChanged().catch((error: unknown) => log.warn({ err: error }, 'session status: could not take the lines down'))
  })
}
