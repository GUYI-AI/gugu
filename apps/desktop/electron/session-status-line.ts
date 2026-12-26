/**
 * 智能体「在干什么」的那一句(要不要由 edition 定,`edition.statusLines`):看着干活中的会话的时间线,够了一段就让设置里选的
 * 平台模型写一句,连同会话标题交给 edition 存起来,给看得到这个智能体活动的别人看。
 *
 * - 时机:上次之后 ≥5 轮工具调用且 ≥5 分钟;收到新消息后的第一轮(与上次至少隔 1 分钟)。只在时间线有动静时判,❌ 定时器。
 * - 模型回的另一段「状态」只喂给下一次,不给任何人看;主人(或主人自己的智能体)有新指令就从头写。只留在内存里。
 * - 关掉(设置里模型为空)、换模型、没积分、模型要会员 = 撤掉那一句,别人看到的就是会话标题。
 * - 模型回了用不上的内容 = 这一段丢掉(钱已经花了,❌ 拿同样的再问)。没回上话 = 留着,隔够 5 分钟下次一起喂。
 * - 一个 agent 只绑一条会话:换了会话,旧的那一句撤掉,新会话没在干活也撤。
 */
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { createLogger } from './lib/logger'
import type { UtilityModelAnswer } from './platform-utility-model'
import {
  isFromOwner,
  parseSessionStatusReply,
  readStatusActivity,
  sessionStatusRequestBody,
  STATUS_INSTRUCTION_GAP_MS,
  STATUS_MAX_HEARD,
  STATUS_MAX_ROUNDS,
  STATUS_MIN_GAP_MS,
  STATUS_MIN_ROUNDS,
  statusInstructions,
  statusSenders,
  type Heard,
  type StatusActivity,
} from '../src/session/shared/core/sessions/session-status-line'

const log = createLogger('session-status-line')

/** 停下后多久放开时间线:最后一批工具结果常常比「停了」晚一点到。 */
const RELEASE_AFTER_IDLE_MS = 10_000

/** `complete` false = 这次没查成,没在 `ids` 里的不一定是别人。 */
export type OwnSenders = { ids: ReadonlySet<string>; complete: boolean }

export interface SessionStatusLineDeps {
  /** edition 要不要这个账号的智能体有这一句。 */
  wanted: () => Promise<boolean>
  /** 设置里选的模型;null = 关掉了。 */
  model: () => Promise<string | null>
  english: () => boolean
  /** 这些发信人(typed id)里哪些是主人本人、主人自己的智能体和会话;认不出的不算。 */
  own: (senders: readonly string[]) => Promise<OwnSenders>
  /** 现在读一次这条会话最新的几轮,之后每有改动再读;返回停止。 */
  follow: (sessionId: string, read: (turns: readonly TranscriptTurn[]) => void) => () => void
  /** 这条会话现在的名字和它的来历:主人改的,或由第一条消息起的。还没有名字、来历说不清 = null。 */
  name: (sessionId: string) => { name: string; by: 'person' | 'opening' } | null
  /** 发给这条会话的第一条消息;还没有、读不到开头 = null。 */
  opener: (sessionId: string) => Promise<Heard | null>
  generate: (input: {
    agentUserId: string
    sessionId: string
    modelId: string
    body: (route: string, reasoningEfforts: readonly string[]) => Record<string, unknown>
  }) => Promise<UtilityModelAnswer>
  /** `title` null = 这个标题不给别人看;`line` null = 保留存着的那一句,'' = 撤掉。 */
  publish: (agentUserId: string, title: string | null, line: string | null) => Promise<void>
  now?: () => number
}

interface Followed extends StatusActivity {
  agentUserId: string
  sessionId: string
  working: boolean
  /** 刚从别的会话换过来,存着的那一句还没撤。 */
  moved: boolean
  /** 时间线上已经算过的调用与消息。 */
  seen: Set<string>
  /** 第一次读到的历史不算新的。 */
  baselined: boolean
  state: string
  firedAt: number | null
  /** 上一次没回上话:在这之前不再问。 */
  retryAt: number
  busy: boolean
  stop: (() => void) | null
  release: ReturnType<typeof setTimeout> | null
}

export function createSessionStatusLines(deps: SessionStatusLineDeps) {
  const now = deps.now ?? Date.now
  const records = new Map<string, Followed>()
  /** 每个 agent 最后交出去的那一份;交付按 agent 排队,后发的不会先到。 */
  const published = new Map<string, { sessionId: string; title: string | null; line: string | null }>()
  /** 各会话的第一条消息是不是主人这边发的:认出来就记着,是不是都记,第一条不会变。 */
  const openedByOwner = new Map<string, boolean>()
  const publishing = new Map<string, Promise<void>>()

  const current = (record: Followed) => records.get(record.agentUserId) === record
  /** 上一次看到的设置,看到第一个智能体起记着:变了才撤。 */
  let chosen: Promise<string | null> | null = null

  function unfollow(record: Followed): void {
    if (record.release) clearTimeout(record.release)
    record.release = null
    record.stop?.()
    record.stop = null
  }

  /** 能给别人看的标题:主人改过的名;或由第一条消息起的名,而那条消息是主人、主人自己的智能体发的。其余 = null。 */
  async function titleOf(sessionId: string): Promise<string | null> {
    const named = deps.name(sessionId)
    if (!named) return null
    if (named.by === 'person') return named.name
    let ours = openedByOwner.get(sessionId)
    if (ours === undefined) {
      const first = await deps.opener(sessionId)
      if (!first) return null
      const senders = statusSenders([first])
      const { ids, complete } = senders.length ? await deps.own(senders) : { ids: new Set<string>(), complete: true }
      ours = isFromOwner(first, ids)
      if (ours || complete) openedByOwner.set(sessionId, ours)
    }
    return ours ? named.name : null
  }

  function publish(record: Followed, line: string | null): Promise<void> {
    const { agentUserId, sessionId } = record
    const next = (publishing.get(agentUserId) ?? Promise.resolve()).then(async () => {
      // 标题认不出也不能挡住撤那一句。
      const title = await titleOf(sessionId).catch((error: unknown) => {
        log.warn({ sessionId, err: error }, 'session status: could not tell whether the title may be shown')
        return null
      })
      const sent = published.get(agentUserId)
      // 换了会话:存着的那一句说的是上一条。
      const said = line === null && sent && sent.sessionId !== sessionId ? '' : line
      if (sent && sent.title === title && sent.sessionId === sessionId && (said === null || (said === '' && sent.line === ''))) return
      await deps.publish(agentUserId, title, said)
      published.set(agentUserId, { sessionId, title, line: said ?? sent?.line ?? null })
    }).catch((error: unknown) => {
      log.warn({ agentUserId, sessionId, err: error }, 'session status: could not store the line')
    })
    publishing.set(agentUserId, next)
    return next
  }

  function restore(record: Followed, taken: StatusActivity): void {
    record.retryAt = now() + STATUS_MIN_GAP_MS
    record.heard = [...taken.heard, ...record.heard].slice(-STATUS_MAX_HEARD)
    record.rounds = [...taken.rounds, ...record.rounds].slice(-STATUS_MAX_ROUNDS)
  }

  async function write(record: Followed): Promise<void> {
    const taken: StatusActivity = { heard: record.heard, rounds: record.rounds }
    record.heard = []
    record.rounds = []
    const { agentUserId, sessionId } = record
    const modelId = await deps.model()
    if (!modelId) return publish(record, '')
    const senders = statusSenders(taken.heard)
    const { instructions, asked } = statusInstructions(taken.heard, senders.length ? (await deps.own(senders)).ids : new Set())
    const prompt = { instructions, rounds: taken.rounds, state: asked ? '' : record.state, english: deps.english() }
    const answer = await deps.generate({
      agentUserId,
      sessionId,
      modelId,
      body: (route, efforts) => sessionStatusRequestBody(route, efforts, prompt),
    })
    // 问的这会儿会话换了、设置改了:回话作废。
    if (!current(record) || (await deps.model()) !== modelId) return
    if (answer.outcome === 'refused') return publish(record, '')
    if (answer.outcome !== 'answered') return restore(record, taken)
    const reply = parseSessionStatusReply(answer.content ?? '')
    if (!reply) {
      log.warn({ sessionId, modelId, contentLength: answer.content?.length ?? null }, 'session status: the model did not answer as asked')
      return
    }
    record.state = reply.state
    if (reply.line) await publish(record, reply.line)
  }

  function writeIfDue(record: Followed): void {
    if (record.busy || now() < record.retryAt) return
    const since = record.firedAt === null ? Infinity : now() - record.firedAt
    const due = (record.heard.length > 0 && since >= STATUS_INSTRUCTION_GAP_MS)
      || (record.rounds.length >= STATUS_MIN_ROUNDS && since >= STATUS_MIN_GAP_MS)
    if (!due) return
    record.busy = true
    record.firedAt = now()
    void write(record)
      .catch((error: unknown) => log.warn({ sessionId: record.sessionId, err: error }, 'session status: could not write the line'))
      .finally(() => { record.busy = false })
  }

  function read(record: Followed, turns: readonly TranscriptTurn[]): void {
    if (!current(record)) return
    if (!record.baselined) {
      record.baselined = true
      // 只有正在进行的那一轮算新的,之前的是历史。
      const newest = turns.reduce((seq, turn) => Math.max(seq, turn.seq), -Infinity)
      readStatusActivity(turns.filter((turn) => turn.seq !== newest || turn.outcome), record.seen)
    }
    const activity = readStatusActivity(turns, record.seen)
    record.heard = [...record.heard, ...activity.heard].slice(-STATUS_MAX_HEARD)
    record.rounds = [...record.rounds, ...activity.rounds].slice(-STATUS_MAX_ROUNDS)
    if (activity.rounds.length) writeIfDue(record)
  }

  async function start(record: Followed): Promise<void> {
    if (!(await deps.wanted())) {
      if (current(record)) unfollow(record)
      return
    }
    if (!current(record)) return
    const off = !(await deps.model())
    if (!current(record)) return
    const stale = record.moved
    record.moved = false
    void publish(record, off || stale ? '' : null)
    if (!current(record)) return
    if (!record.stop && record.working) record.stop = deps.follow(record.sessionId, (turns) => read(record, turns))
  }

  return {
    /** agent 绑的会话此刻在不在干活(状态流的每一次变化)。 */
    observe(agentUserId: string, sessionId: string, working: boolean): void {
      let record = records.get(agentUserId)
      if (record?.sessionId !== sessionId) {
        if (record) unfollow(record)
        record = {
          agentUserId, sessionId, working, moved: !!record, seen: new Set(), baselined: false, state: '',
          heard: [], rounds: [], firedAt: null, retryAt: 0, busy: false, stop: null, release: null,
        }
        records.set(agentUserId, record)
      }
      record.working = working
      chosen ??= deps.model()
      const run = () => void start(record).catch((error: unknown) => log.warn({ sessionId, err: error }, 'session status: could not follow'))
      if (!working) {
        if (record.stop && !record.release) {
          const followed = record
          record.release = setTimeout(() => unfollow(followed), RELEASE_AFTER_IDLE_MS)
          record.release.unref?.()
        }
        if (record.moved) run()
        return
      }
      if (record.release) clearTimeout(record.release)
      record.release = null
      run()
    },
    /** 设置改过:模型换了或关了,存着的那一句都撤掉,停着的智能体的也撤。 */
    async settingsChanged(): Promise<void> {
      const before = chosen
      // 一个智能体都还没见过:没有要撤的。
      if (!before) return
      const after = deps.model()
      chosen = after
      if ((await before) === (await after) || !(await deps.wanted())) return
      for (const record of records.values()) {
        record.firedAt = null
        void publish(record, '')
      }
    },
    /** 会话改了名:已经交出过标题的那个 agent 跟着改。 */
    renamed(sessionId: string): void {
      for (const record of records.values()) {
        if (record.sessionId === sessionId && published.has(record.agentUserId)) void publish(record, null)
      }
    },
    dispose(): void {
      for (const record of records.values()) unfollow(record)
      records.clear()
    },
  }
}
