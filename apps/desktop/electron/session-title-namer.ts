/**
 * #7337 咕咕给新会话起名。新建一条会话先用序号名;短首轮直接成为自动名,长首轮在 agent 身份就绪后交给一个模型要一个短名
 * (走哪个模型、怎么调见 sessionpage/utility-model.ts)。
 * 问的不是咕咕模型、又没问到(引擎自带登录没有可调的地址、连接拒了、回话用不上)时:先把 30 秒预算留给引擎自己起名,
 * 到点仍是序号名就用首轮第一句。
 *
 * - 自动名先到先得、只起一次:harness 先起了名、或人先改了名,模型回来的那一刻 `applyTitle` 就不收(判据在落库事务里)。
 * - 预算 30 秒(签票 + 模型,`SESSION_TITLE_TIMEOUT_MS`):过了就放弃,名字留在序号名 / harness 起的名上;不等待、不重试。
 *   显示层的「正在生成名称…」独立于请求预算,最多显示 10 秒。之后先显示序号名,起名回来后仍由 `applyTitle` 判定。
 * - 长首轮没积分、模型要会员、没登录 = 不调用模型,与关掉起名一样安静;这不是故障,只记 info。起名的模型签不出票
 *   (下架、不在 Chat Completions 上、服务连不上)是故障:记 warn,结局 `failed`。
 *
 * 签票必须挂在一个归当前账号的 agent 名下,而新会话的身份是建完之后才供给的 ⇒ 建会话时只记下来,
 * 等 `onSessionpageAgentProvisioned` 那一刻再起;本机身份到了之后它的云端那一发可能还在路上,签票前先等它落地
 * (与会话自己签平台票同一个约定)。30 秒预算从身份落地那一刻算。
 */
import type { RuntimeAuthProvider } from '@gugu/core'
import { parseCreatedAt, SESSION_TITLE_TIMEOUT_MS } from '@gugu/core/shared/agentDefaultName'
import { createLogger } from './lib/logger'
import { askUtilityModel } from './sessionpage/utility-model'
import {
  firstSentenceTitle,
  parseGeneratedSessionTitle,
  SESSION_TITLE_DEFAULT_MODEL,
  sessionTitleRequestBody,
  shouldGenerateSessionTitle,
  shortFirstUtteranceTitle,
} from '../src/session/shared/core/sessions/session-title-namer'

const log = createLogger('session-title-namer')

/** 签票时报的「引擎」:不是哪个 harness,只是账本上认得出这张票是起名签的。 */
const SESSION_TITLE_ENGINE_ID = 'gugu-session-title'
/**
 * 建会话到拿到身份之间最多等这么久;也用来认出「新建」—— 恢复归档也发 `session:created`,
 * 那是一条老会话,❌ 为它花一次调用。
 */
const PENDING_WINDOW_MS = 2 * 60_000

type SessionTitleOutcome =
  | 'named'
  | 'first-sentence'
  | 'superseded'
  | 'not-pending'
  | 'disabled'
  | 'not-fallback'
  | 'too-short'
  | 'signed-out'
  | 'refused'
  | 'timeout'
  | 'failed'
  | 'unusable'

interface SessionTitleNamerDeps {
  authProvider: () => RuntimeAuthProvider | null
  /** 等这个 agent 的云端身份落地(签平台票要它);供给失败即抛。 */
  awaitAgentIdentity: (agentUserId: string) => Promise<void>
  /** 设置里选的起名模型(null = 关掉了)与追加的起名要求。 */
  titleSettings: () => Promise<{ model: string | null; instructions: string }>
  /** 这条会话此刻是不是引擎默认名,以及它的首轮。 */
  titleState: (sessionId: string) => { fallback: boolean; firstUtterance: string | undefined }
  /** 落名;返回 false = 这一刻已经有别的名(人改的 / harness 起的),不收。 */
  applyTitle: (sessionId: string, title: string) => Promise<boolean>
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

export function createSessionTitleNamer(deps: SessionTitleNamerDeps) {
  const now = deps.now ?? Date.now
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const pending = new Map<string, number>()

  function forgetStale(): void {
    for (const [sessionId, at] of pending) if (now() - at > PENDING_WINDOW_MS) pending.delete(sessionId)
  }

  /** The engine may still name it itself (Claude Code does a few seconds in), so it gets the rest of the budget. */
  async function nameByFirstSentence(sessionId: string, startedAt: number): Promise<SessionTitleOutcome> {
    await wait(Math.max(0, SESSION_TITLE_TIMEOUT_MS - (now() - startedAt)))
    const state = deps.titleState(sessionId)
    const title = firstSentenceTitle(state.firstUtterance)
    if (!state.fallback || !title || !await deps.applyTitle(sessionId, title)) return 'superseded'
    return 'first-sentence'
  }

  async function name(sessionId: string, agentUserId: string, startedAt: number): Promise<SessionTitleOutcome> {
    const { model, instructions } = await deps.titleSettings()
    if (!model) return 'disabled'
    const state = deps.titleState(sessionId)
    if (!state.fallback) return 'not-fallback'
    if (!shouldGenerateSessionTitle(state.firstUtterance)) {
      const title = shortFirstUtteranceTitle(state.firstUtterance)
      if (!title) return 'too-short'
      const applied = await deps.applyTitle(sessionId, title)
      log.info({ sessionId, applied, elapsedMs: now() - startedAt }, 'session title: used the short first turn')
      return applied ? 'named' : 'superseded'
    }
    const authProvider = deps.authProvider()
    if (!authProvider) return 'signed-out'
    log.info({ sessionId, agentUserId }, 'session title: waiting for cloud identity')
    try {
      await deps.awaitAgentIdentity(agentUserId)
    } catch (error) {
      log.warn({ sessionId, agentUserId, err: error }, 'session title: the agent identity never landed, keeping the current title')
      return 'failed'
    }

    const answer = await askUtilityModel({
      authProvider,
      agentUserId,
      engineId: SESSION_TITLE_ENGINE_ID,
      modelId: model,
      guguModelId: SESSION_TITLE_DEFAULT_MODEL,
      sessionId,
      body: (route, efforts) => sessionTitleRequestBody(route, efforts, state.firstUtterance ?? '', instructions),
      timeoutMs: SESSION_TITLE_TIMEOUT_MS,
      log,
      label: 'session title',
      kept: ', keeping the current title',
    })
    const title = answer.outcome === 'answered' ? parseGeneratedSessionTitle(answer.content ?? '') : null
    if (answer.outcome === 'answered' && !title) {
      log.warn({ sessionId, model, contentLength: answer.content?.length ?? null }, 'session title: the model did not return a usable name')
    }
    if (!title) {
      if (answer.own) return nameByFirstSentence(sessionId, startedAt)
      return answer.outcome === 'answered' ? 'unusable' : answer.outcome
    }
    const applied = await deps.applyTitle(sessionId, title)
    log.info({ sessionId, model, applied, elapsedMs: now() - startedAt }, 'session title: generated')
    return applied ? 'named' : 'superseded'
  }

  return {
    /** 一条会话出现在列表里。只认刚建的(恢复归档的老会话也走这条事件)。 */
    sessionCreated(session: { id: string; createdAt?: string }): void {
      forgetStale()
      const createdAt = parseCreatedAt(session.createdAt)
      if (createdAt !== null && now() - createdAt > PENDING_WINDOW_MS) return
      pending.set(session.id, now())
    },
    /** 这条会话拿到了 agent 身份:刚建的就起名。返回结局(测试与日志用)。 */
    async agentProvisioned(sessionId: string, agentUserId: string): Promise<SessionTitleOutcome> {
      forgetStale()
      const startedAt = now()
      const outcome = pending.delete(sessionId)
        ? await name(sessionId, agentUserId, startedAt)
        : 'not-pending'
      log.info({ sessionId, agentUserId, outcome, elapsedMs: now() - startedAt, ...(outcome === 'timeout' ? { budgetMs: SESSION_TITLE_TIMEOUT_MS } : {}) }, 'session title: finished')
      return outcome
    },
  }
}
