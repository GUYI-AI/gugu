/**
 * 智能体「在干什么」的那一句(要不要由 edition 定,`edition.statusLines`):有人要看时,读这个智能体在本机那条会话最新的
 * 几轮,让设置里选的平台模型写一句,交给 edition 存起来。没人看就不写。
 *
 * - 请求从主人自己的频道来(订上、重连各读一遍),每个只发给本机一次。
 * - 关掉(设置里模型为空)= 撤掉存着的那一句:被要到时撤,关掉的那一下把本机智能体的都撤。
 * - 换了模型、没积分、模型要会员、模型回了用不上的内容:留着上一句。
 */
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { createLogger } from './lib/logger'
import type { UtilityModelAnswer } from './platform-utility-model'
import {
  parseSessionStatusReply,
  readStatusActivity,
  sessionStatusRequestBody,
  statusInstructions,
  statusSenders,
} from '../src/session/shared/core/sessions/session-status-line'

const log = createLogger('session-status-line')

/** 这么久里新出现的智能体一起问一次。 */
const NEW_AGENTS_MS = 1_000

export interface SessionStatusLineDeps {
  /** 登录着的、且 edition 要给它写的账号;否则 null。 */
  owner: () => Promise<string | null>
  /** 本机的智能体和各自绑的会话。 */
  agents: () => ReadonlyMap<string, string>
  /** 订主人的频道:每来一声、每次(重新)订上都调 `asked`;返回停止。 */
  listen: (ownerId: string, asked: () => Promise<void>) => Promise<() => Promise<void>>
  /** 这些智能体里此刻被要的。 */
  take: (agentUserIds: string[]) => Promise<string[]>
  /** 设置里选的模型;null = 关掉了。 */
  model: () => Promise<string | null>
  english: () => boolean
  /** 这些发信人(typed id)里哪些是主人本人、主人自己的智能体和会话;认不出的不算。 */
  own: (senders: readonly string[]) => Promise<ReadonlySet<string>>
  /** 这条会话最新的几轮。 */
  turns: (sessionId: string) => Promise<readonly TranscriptTurn[]>
  generate: (input: {
    agentUserId: string
    sessionId: string
    modelId: string
    body: (route: string, reasoningEfforts: readonly string[]) => Record<string, unknown>
  }) => Promise<UtilityModelAnswer>
  /** `line` '' = 撤掉存着的那一句。 */
  publish: (agentUserId: string, line: string) => Promise<void>
}

export function createSessionStatusLines(deps: SessionStatusLineDeps) {
  let listening: { ownerId: string; stop: Promise<() => Promise<void>> } | null = null
  let soon: ReturnType<typeof setTimeout> | null = null

  async function write(agentUserId: string, sessionId: string): Promise<void> {
    const modelId = await deps.model()
    if (!modelId) return deps.publish(agentUserId, '')
    const { heard, rounds } = readStatusActivity(await deps.turns(sessionId))
    if (!heard.length && !rounds.length) return
    const senders = statusSenders(heard)
    const instructions = statusInstructions(heard, senders.length ? await deps.own(senders) : new Set())
    const answer = await deps.generate({
      agentUserId,
      sessionId,
      modelId,
      body: (route, efforts) => sessionStatusRequestBody(route, efforts, { instructions, rounds, english: deps.english() }),
    })
    // 问的这会儿设置改了:回话作废。
    if (answer.outcome !== 'answered' || (await deps.model()) !== modelId) return
    const line = parseSessionStatusReply(answer.content ?? '')
    if (line) return deps.publish(agentUserId, line)
    log.warn({ sessionId, modelId, contentLength: answer.content?.length ?? null }, 'session status: the model did not answer as asked')
  }

  async function answer(): Promise<void> {
    const agents = deps.agents()
    if (!agents.size) return
    const asked = await deps.take([...agents.keys()])
    await Promise.all(asked.map((agentUserId) => write(agentUserId, agents.get(agentUserId)!).catch((error: unknown) =>
      log.warn({ agentUserId, err: error }, 'session status: could not write the line'))))
  }

  /** 按登录着的账号订上或退订。 */
  async function follow(): Promise<void> {
    const ownerId = await deps.owner()
    if (ownerId === (listening?.ownerId ?? null)) return
    void listening?.stop.then((stop) => stop(), () => {})
    const next = ownerId ? { ownerId, stop: deps.listen(ownerId, answer) } : null
    listening = next
    // 没订上:下一次智能体有动静时再订。
    await next?.stop.catch((error: unknown) => {
      if (listening === next) listening = null
      throw error
    })
  }

  const warn = (error: unknown) => log.warn({ err: error }, 'session status: could not read what is asked for')

  return {
    /** 本机的智能体有动静(`appeared` = 多了一个):订阅跟着账号走,新出现的可能正被要着。 */
    agentsChanged(appeared: boolean): void {
      void follow().catch(warn)
      if (!appeared || soon) return
      soon = setTimeout(() => {
        soon = null
        if (listening) void answer().catch(warn)
      }, NEW_AGENTS_MS)
      soon.unref?.()
    },
    /** 设置改过:关掉了就把本机智能体存着的那一句都撤掉。 */
    async settingsChanged(): Promise<void> {
      if (await deps.model() || !(await deps.owner())) return
      await Promise.all([...deps.agents().keys()].map((agentUserId) => deps.publish(agentUserId, '')))
    },
  }
}
