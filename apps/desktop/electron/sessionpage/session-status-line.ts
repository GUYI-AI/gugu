import type { RuntimeAuthProvider } from '@gugu/core'
import { requireRuntimeAuth } from '@gugu/core'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { sliceWholeCharacters } from '@gugu/core/shared/unicodeSlice'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { EditionStatusLines } from '@gugu/edition-api/contract/main'
import { edition } from '@gugu/edition/main'
import { createLogger } from '../lib/logger'
import { callUtilityModel } from '../platform-utility-model'
import { createSessionStatusLines, type SessionStatusLineDeps } from '../session-status-line'
import { agentStatusFeed } from './agent-status-feed'
import { appSettingsService, knownSessionName, readSessionRow, sessionEvents, sessionHostLocale } from './host-api/session-state'

const log = createLogger('session-status-line')

/** 签票时报的「引擎」:账本上认得出这张票是写这一句签的。 */
const STATUS_ENGINE_ID = 'gugu-session-status'
const MODEL_TIMEOUT_MS = 30_000
const PUBLISH_TIMEOUT_MS = 15_000
/** 时间线一直在动时,最多这么久读一次。 */
const READ_COALESCE_MS = 3_000
/** 终端会话第一轮时记录还没写出来:过一会儿再打开。 */
const REOPEN_MS = 30_000
/** 后端收的标题上限。 */
const TITLE_CHARS = 200

/** 现在读一次这条会话最新的几轮,之后时间线每有改动再读。返回停止。 */
function followTimeline(sessionId: string, read: (turns: readonly TranscriptTurn[]) => void): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let close = () => {}
  const later = (ms: number, work: () => Promise<void>) => {
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = null
      run(work)
    }, ms)
    timer.unref?.()
  }
  const run = (work: () => Promise<void>) => {
    void work().catch((error: unknown) => log.warn({ sessionId, err: error }, 'session status: could not read the timeline'))
  }
  const open = async (): Promise<void> => {
    // Loaded on first use, like the other host readers of the timeline service.
    const { acquire, release } = await import('@main/core/session-timeline/timeline-entries')
    if (stopped) return
    const opened = await acquire(sessionId)
    // A stand-in (no record to read yet) never changes.
    if (!opened.ok || opened.value.standIn || stopped) {
      if (opened.ok) release(opened.value)
      later(REOPEN_MS, open)
      return
    }
    const entry = opened.value
    const readNow = async () => {
      const snapshot = await entry.timeline.getSnapshot({ limit: 3 })
      if (!stopped) read(snapshot.turns)
    }
    const unsubscribe = entry.timeline.subscribe(entry.timeline.getCursor(), (result) => {
      if (!result.ok || result.batch.turns.length) later(READ_COALESCE_MS, readNow)
    })
    close = () => {
      unsubscribe()
      release(entry)
    }
    await readNow()
  }
  run(open)
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    close()
  }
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
    follow: followTimeline,
    title: (sessionId) => {
      const row = readSessionRow(sessionId)
      return (row && knownSessionName(row)) || null
    },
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
        title: sliceWholeCharacters(title, 0, TITLE_CHARS),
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
}
