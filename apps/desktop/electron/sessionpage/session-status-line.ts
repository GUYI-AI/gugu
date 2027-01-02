import type { RuntimeAuthProvider } from '@gugu/core'
import { requireRuntimeAuth } from '@gugu/core'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { EditionStatusLines } from '@gugu/edition-api/contract/main'
import { edition } from '@gugu/edition/main'
import { createLogger } from '../lib/logger'
import { subscribeDesktopOwnerBroadcast } from '../owned-agent-changes'
import { boundAgentSessions } from '../session/main/core/sessionpage/sessionpage-session-agent'
import { createSessionStatusLines, type SessionStatusLineDeps } from '../session-status-line'
import { SESSION_STATUS_DEFAULT_MODEL } from '../../src/session/shared/core/sessions/session-status-line'
import { supabase } from '../supabase'
import { askUtilityModel } from './utility-model'
import { loadSessionpageCanonicalAgentIdentities } from './sessionpage-agent-identity'
import { appSettingsService, sessionHostLocale } from './host-api/session-state'

const log = createLogger('session-status-line')

/** 签票时报的「引擎」:账本上认得出这张票是写这一句签的。 */
const STATUS_ENGINE_ID = 'gugu-session-status'
/** 一句话看最新的几轮。 */
const TURNS_READ = 3
/** 正在跑的那一轮要等运行时报上来;运行时卡住时最多等这么久,按记录里已有的写。 */
const LIVE_WAIT_MS = 5_000
const MODEL_TIMEOUT_MS = 30_000
const CLOUD_TIMEOUT_MS = 15_000

async function newestTurns(sessionId: string): Promise<readonly TranscriptTurn[]> {
  // Loaded on first use, like the other host readers of the timeline service.
  const { readNewestTurns } = await import('@main/core/session-timeline/timeline-entries')
  const read = await readNewestTurns(sessionId, { limit: TURNS_READ, liveWaitMs: LIVE_WAIT_MS })
  if (!read.ok) throw new Error(`session status: could not read the timeline of ${sessionId}`)
  return read.value
}

/** 主人本人和主人名下的智能体;查不到的一律当别人。自己会话直发来的不用查,见 `readStatusActivity`。 */
async function ownSenders(auth: { accessToken: string; userId: string }, senders: readonly string[]): Promise<ReadonlySet<string>> {
  const own = new Set<string>()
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
      log.warn({ err: error }, 'session status: could not tell whose agents sent a message')
    }
  }
  return own
}

function sessionStatusLineDeps(
  statusLines: EditionStatusLines,
  desktopAuthProvider: () => RuntimeAuthProvider | null,
): SessionStatusLineDeps {
  const signedIn = async () => (await desktopAuthProvider()?.getAuth()) ?? null
  const cloud = async () => {
    const authProvider = desktopAuthProvider()
    if (!authProvider) throw new Error('session status: signed out')
    return { supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(),
      auth: await requireRuntimeAuth(authProvider, 'session status'), signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS) }
  }
  return {
    owner: async () => {
      const auth = await signedIn()
      return auth && statusLines.wanted(auth.accessToken) ? auth.userId : null
    },
    agents: (ownerId) => boundAgentSessions(ownerId, process.env),
    listen: (ownerId, asked) => subscribeDesktopOwnerBroadcast({ supabase, warn: (message) => log.warn({}, message),
      topic: `gugu:user:${ownerId}:events`, event: statusLines.event, said: 'Session status', onChanged: asked }),
    take: async (agentUserIds) => statusLines.take({ ...(await cloud()), agentUserIds }),
    model: async () => (await appSettingsService.get('sessions')).statusModel,
    english: () => !sessionHostLocale().startsWith('zh'),
    own: async (senders) => {
      const auth = await signedIn()
      return auth ? ownSenders(auth, senders) : new Set()
    },
    turns: newestTurns,
    generate: async (input) => {
      const authProvider = desktopAuthProvider()
      if (!authProvider) return { outcome: 'signed-out' }
      return askUtilityModel({
        ...input,
        guguModelId: SESSION_STATUS_DEFAULT_MODEL,
        authProvider,
        engineId: STATUS_ENGINE_ID,
        timeoutMs: MODEL_TIMEOUT_MS,
        log,
        label: 'session status',
        kept: '',
      })
    },
    publish: async (agentUserId, line) => statusLines.publish({ ...(await cloud()), agentUserId, line }),
  }
}

/** 有人要看时,给本机被要的智能体写「在干什么」的那一句(edition 要的账号才订)。返回的 `follow` 在设备续上租约时叫。 */
export function installSessionStatusLines(desktopAuthProvider: () => RuntimeAuthProvider | null): { follow: () => void } {
  if (!edition.statusLines) return { follow: () => {} }
  const lines = createSessionStatusLines(sessionStatusLineDeps(edition.statusLines, desktopAuthProvider))
  edition.statusLines.onAccessChange?.(lines.follow)
  appSettingsService.onChange((key) => {
    if (key !== 'sessions') return
    void lines.settingsChanged().catch((error: unknown) => log.warn({ err: error }, 'session status: could not take the lines down'))
  })
  return lines
}
