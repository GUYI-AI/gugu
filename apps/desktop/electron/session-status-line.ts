/**
 * 智能体「在干什么」的那一句(要不要由 edition 定,`edition.statusLines`):有人要看时,读这个智能体在本机那条会话最新的
 * 几轮,让一个模型写一句(走哪个见 sessionpage/utility-model.ts),交给 edition 存起来。没人看就不写。
 *
 * - 请求从主人自己的频道来(订上、重连各读一遍),每个只发给本机一次。
 * - 一次被要很多句时排着写,整台电脑同时最多写 `WRITES_AT_ONCE` 句:每一句都要开一条会话记录、叫一次模型。
 * - 没有可问的模型(引擎自带登录、安装又不提供咕咕模型)= 撤掉存着的那一句。
 * - 关掉(设置里模型为空)= 撤掉存着的那一句:被要到时撤,关掉的那一下把本机智能体的都撤。
 * - 换了模型、没积分、模型要会员、模型回了用不上的内容:留着上一句。回话用不上的那份内容,这台电脑不再问第二次:
 *   每问一次都花主人的钱。
 */
import { mapWithConcurrency } from '@gugu/core/shared/mapWithConcurrency'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { createLogger } from './lib/logger'
import type { UtilityModelAnswer } from './sessionpage/utility-model'
import {
  parseSessionStatusReply,
  readStatusActivity,
  sessionStatusRequestBody,
  statusInstructions,
  statusSenders,
} from '../src/session/shared/core/sessions/session-status-line'

const log = createLogger('session-status-line')

const WRITES_AT_ONCE = 3

export interface SessionStatusLineDeps {
  /** 登录着的、且 edition 要给它写的账号;否则 null。 */
  owner: () => Promise<string | null>
  /** 这个账号在本机的智能体和各自绑的会话(花名册;没开着的会话也在内)。 */
  agents: (ownerId: string) => Promise<ReadonlyMap<string, string>>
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
  /** 各智能体上一回没得到能用的一句时,问的是什么。 */
  const unusable = new Map<string, string>()
  /** 上一批写完(或没写成)。 */
  let written: Promise<void> = Promise.resolve()

  async function write(ownerId: string, agentUserId: string, sessionId: string): Promise<void> {
    const modelId = await deps.model()
    if (await deps.owner() !== ownerId) return
    if (!modelId) return deps.publish(agentUserId, '')
    const { heard, rounds } = readStatusActivity(await deps.turns(sessionId))
    if (!heard.length && !rounds.length) return
    const senders = statusSenders(heard)
    const instructions = statusInstructions(heard, senders.length ? await deps.own(senders) : new Set())
    const asking = JSON.stringify([modelId, instructions, rounds])
    if (unusable.get(agentUserId) === asking) return
    if (await deps.owner() !== ownerId) return
    const answer = await deps.generate({
      agentUserId,
      sessionId,
      modelId,
      body: (route, efforts) => sessionStatusRequestBody(route, efforts, { instructions, rounds, english: deps.english() }),
    })
    // 问的这会儿设置改了:回话作废。
    if ((await deps.model()) !== modelId || await deps.owner() !== ownerId) return
    if (answer.outcome === 'unavailable') return deps.publish(agentUserId, '')
    if (answer.outcome !== 'answered') return
    const line = parseSessionStatusReply(answer.content ?? '')
    if (line) return deps.publish(agentUserId, line)
    unusable.set(agentUserId, asking)
    log.warn({ sessionId, modelId, contentLength: answer.content?.length ?? null }, 'session status: the model did not answer as asked')
  }

  /** 来几声都一批接一批写,上限才是整台电脑的。 */
  function answer(ownerId: string): Promise<void> {
    const batch = written.then(() => writeAsked(ownerId))
    written = batch.catch(() => {})
    return batch
  }

  async function writeAsked(ownerId: string): Promise<void> {
    if (await deps.owner() !== ownerId) return
    const agents = await deps.agents(ownerId)
    if (!agents.size) return
    const asked = await deps.take([...agents.keys()])
    await mapWithConcurrency(asked, (agentUserId) => write(ownerId, agentUserId, agents.get(agentUserId)!).catch((error: unknown) =>
      log.warn({ agentUserId, err: error }, 'session status: could not write the line')), WRITES_AT_ONCE)
  }

  /** 按登录着的账号订上或退订。 */
  let revision = 0
  async function follow(): Promise<void> {
    const generation = ++revision
    const ownerId = await deps.owner()
    if (generation !== revision) return
    if (ownerId === (listening?.ownerId ?? null)) return
    unusable.clear()
    void listening?.stop.then((stop) => stop(), () => {})
    const next = ownerId ? { ownerId, stop: deps.listen(ownerId, () => answer(ownerId)) } : null
    listening = next
    // 没订上:下一次续租再订。
    await next?.stop.catch((error: unknown) => {
      if (listening === next) listening = null
      throw error
    })
  }

  return {
    /** 这台设备每次续上在线租约时叫一次(头一次即开机、登录后):订阅跟着账号走。 */
    follow(): void {
      void follow().catch((error: unknown) => log.warn({ err: error }, 'session status: could not listen for what is asked for'))
    },
    /** 设置改过:关掉了就把本机智能体存着的那一句都撤掉。 */
    async settingsChanged(): Promise<void> {
      if (await deps.model()) return
      const ownerId = await deps.owner()
      if (!ownerId) return
      await Promise.all([...(await deps.agents(ownerId)).keys()].map((agentUserId) => deps.publish(agentUserId, '')))
    },
  }
}
