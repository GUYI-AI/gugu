/**
 * delivery-routing S2b 判据:P-E1(游标幂等)/P-E2(after 推进窗口)/P-E4(离线追赶合并)/
 * P-E6(已读回执)/P-E7(nudge 风暴恰好一次)+ 水位停滞读数。「这条消息唤醒谁」不在这里(#6077)。
 *
 * 假云逐字段镜像真云语义(pull_agent_inbox 的过滤 + identity.mark_read_on_deliver 的
 * 精确读行/水位 gap-guard——gate 只看「中间存在他人消息」,whisper 也计入,可永久停滞,#1529B)。
 * SIGKILL 的模拟 = 内存态清空(resetAgentInboxReaderStateForTests)+ 假云原样保留:
 * 进程死掉丢的恰好就是内存,云端游标就是恢复的全部依据。
 *
 * 每条判据都带必失败对照(变异构造为显式测试用例,红以「断言变异后必然出现坏结果」的形式常驻)。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { errorDetail } from '@gugu/session-shared'
import { forgetInboxReceiptDebts } from '@gugu/core/local/agent/inboxRetry'
import {
  __pullOnceUnguardedForTests,
  kickAgentInboxPull,
  pullAgentInbox,
  markInboxRowsRead,
  discloseInboxRowsFailed,
  resetAgentInboxReaderStateForTests,
  type AgentInboxFetchInput,
  type AgentInboxInjectionVerdict,
  type AgentInboxInjectionInput,
  type AgentInboxDeliveryTiming,
  type AgentInboxReaderDeps,
  type AgentInboxUnreadRow,
  unreadRowFromRpc,
  combineCoalescedPulls,
  isSaidInChat,
  postDeliveryDisclosureRow,
  deliveryDisclosureMessage,
} from '@gugu/core/local/agent/agentInboxReader'
import { recordSessionContextRules } from '@gugu/core/local/agent/groupRules'
import { resolveListenModeDefault } from '@gugu/core/cloud/listenMode'
import { buildAgentDeliveryEnvelope, readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { storedMessageLink } from '@gugu/core/shared/ui/guguLink'
import { appInboxUnreadRow } from '@gugu/core/local/agent/appInbox'
import type { SessionArchivalState } from '@gugu/core/shared/sessionArchival'

const AGENT = 'agent-0000-0000-0000-000000000001'
const HUMAN = 'human-0000-0000-0000-000000000002'
const OTHER_AGENT = 'agent-0000-0000-0000-000000000003'

type CloudRow = {
  chatId: string
  id: string
  seq: number
  senderUserId: string | null
  senderType: 'human' | 'agent'
  content: string
  /** Defaults to 'text'; an attachment row is 'attachment', as the server writes it. */
  contentType?: string
  toUserIds?: string[] | null
  isWhisper?: boolean
  replyToSenderUserId?: string | null
  replyToMessageId?: string | null
  replyToContent?: string | null
  threadRootId?: string | null
  /** #5258:入群门比的是这一格。缺省 = 会话开张那一刻,即所有成员都在场之后。 */
  createdAt?: string
  ingestSeq?: number
  fileItemId?: string | null
  fileBlobId?: string | null
  /** A server-written system row's kind (@@@system-notice), as agent_inbox_pull returns it. */
  clientMessageId?: string | null
}

type Membership = { lastReadSeq: number; listenMode: string; notificationLevel: string; joinedAt: string; joinedIngestSeq: number }

/** 逐字段镜像云端两件套:pull_agent_inbox 的候选过滤 + mark_read_on_deliver 的精确读行/水位 gap-guard。
 * ❌ 不镜像「这条消息唤醒谁」(chat.message_wakes_agent):那条规则只有云端一份,这里再抄就是第三份。
 * 用例 post 进来的行都是该交给 AGENT 的;规则本身由 agentWakePredicate6077 的真库用例盯。 */
class FakeCloud {
  rows: CloudRow[] = []
  members = new Map<string, Membership>()
  chatMeta = new Map<string, { kind: 'dm' | 'group'; creatorUserId: string }>()
  readRows = new Set<string>()
  /** 假的服务端时钟:join 与 post 都从它取时刻,与真库同一个 now()。 */
  now = '2026-08-29T00:00:00.000Z'
  /** 假的全局入库序(镜像 chat.messages.ingest_seq,#6327):扫描围栏与入群门都按它判,❌ 按时钟。 */
  ingest = 0
  markReadCalls: Array<{ chatId: string; messageId: string }> = []
  /** identity.users as the pull reads it for `named_identities`. */
  identities = new Map<string, { guguNumber: number | null; displayName: string | null; isAgent: boolean }>()

  addChat(chatId: string, kind: 'dm' | 'group', creatorUserId = HUMAN): void {
    this.chatMeta.set(chatId, { kind, creatorUserId })
  }

  /** #5258:入群时刻由服务端写(BEFORE INSERT 触发器),调用方给不了——所以这里也不接受它当参数。 */
  join(chatId: string, userId: string, membership: Partial<Omit<Membership, 'joinedAt' | 'joinedIngestSeq'>> = {}): void {
    this.members.set(`${chatId}:${userId}`, {
      lastReadSeq: 0,
      listenMode: 'active',
      notificationLevel: 'all',
      joinedAt: this.now,
      joinedIngestSeq: this.ingest,
      ...membership,
    })
  }

  /** 让时间往前走一格,好让「入群前/后」在测试里是两个真实不同的时刻。 */
  advanceClock(iso: string): void {
    this.now = iso
  }

  post(row: CloudRow): void {
    this.ingest += 1
    this.rows.push({ createdAt: this.now, ingestSeq: this.ingest, ...row })
  }

  watermark(chatId: string, userId: string): number {
    return this.members.get(`${chatId}:${userId}`)?.lastReadSeq ?? -1
  }

  fetchUnread = async (input: AgentInboxFetchInput): Promise<AgentInboxUnreadRow[]> => {
    const out: AgentInboxUnreadRow[] = []
    for (const row of this.rows.slice().sort((a, b) => a.chatId.localeCompare(b.chatId) || a.seq - b.seq)) {
      const membership = this.members.get(`${row.chatId}:${input.agentUserId}`)
      if (!membership) continue
      if (input.chatId && row.chatId !== input.chatId) continue
      if (row.senderUserId === input.agentUserId) continue
      if (row.seq <= Math.max(membership.lastReadSeq, input.afterSeq ?? 0)) continue
      if (input.scanAfter && (row.chatId < input.scanAfter.chatId || (row.chatId === input.scanAfter.chatId && row.seq <= input.scanAfter.seq))) continue
      // #6327 扫描围栏(镜像 agent_inbox_pull 的 `m.ingest_seq <= fence`)。
      if ((row.ingestSeq ?? 0) > (input.scanFence ?? this.ingest)) continue
      // #5258 入群门(镜像 v2 的 `m.ingest_seq > cm.joined_ingest_seq`)。
      if ((row.ingestSeq ?? 0) <= membership.joinedIngestSeq) continue
      if (row.isWhisper && !(row.toUserIds ?? []).includes(input.agentUserId)) continue
      if (this.readRows.has(`${row.id}:${input.agentUserId}`)) continue
      const meta = this.chatMeta.get(row.chatId)!
      out.push({
        chatId: row.chatId,
        chatKind: meta.kind,
        clientMessageId: row.clientMessageId ?? null,
        // agent_inbox_pull `named_identities`: the recipients and the quoted sender it knows, never the sender.
        namedIdentities: new Map([...(row.toUserIds ?? []), row.replyToSenderUserId ?? '']
          .filter((id) => id !== row.senderUserId && this.identities.has(id))
          .map((id) => [id, this.identities.get(id)!])),
        chatPublicId: 42,
        chatName: `chat-${row.chatId}`,
        chatCreatorUserId: meta.creatorUserId,
        listenMode: membership.listenMode,
        notificationLevel: membership.notificationLevel,
        lastReadSeq: membership.lastReadSeq,
        id: row.id,
        seq: row.seq,
        senderUserId: row.senderUserId,
        senderType: row.senderType,
        senderDisplayName: row.senderUserId === HUMAN ? 'Ada' : 'Peer',
        senderGuguNumber: null,
        content: row.content,
        contentType: row.contentType ?? 'text',
        fileItemId: row.fileItemId ?? null,
        fileBlobId: row.fileBlobId ?? null,
        toUserIds: row.toUserIds ?? null,
        isWhisper: row.isWhisper ?? false,
        replyToMessageId: row.replyToMessageId ?? null,
        replyToSenderUserId: row.replyToSenderUserId ?? null,
        replyToContent: row.replyToContent ?? null,
        threadRootId: row.threadRootId ?? null,
        isThreadRoot: false,
        createdAt: row.createdAt ?? this.now,
        scanFence: input.scanFence ?? this.ingest,
      })
      if (out.length >= (input.limit ?? 80)) break
    }
    return out
  }

  markRead = async (input: { chatId: string; messageId: string; agentUserId: string }): Promise<void> => {
    this.markReadCalls.push({ chatId: input.chatId, messageId: input.messageId })
    const target = this.rows.find((row) => row.id === input.messageId && row.chatId === input.chatId)
    if (!target) return
    // 精确读行:无条件写(#1529B)。
    this.readRows.add(`${input.messageId}:${input.agentUserId}`)
    const key = `${input.chatId}:${input.agentUserId}`
    const membership = this.members.get(key)
    if (!membership) return
    // 水位 gate:current 与 target 之间存在**他人**消息(不看其已读,whisper 也计入)→ 不前进。
    const gap = this.rows.some((row) =>
      row.chatId === input.chatId
      && row.senderUserId !== input.agentUserId
      && row.seq > membership.lastReadSeq
      && row.seq < target.seq,
    )
    if (gap) return
    membership.lastReadSeq = Math.max(membership.lastReadSeq, target.seq)
  }
}

/** `keys`: the fields the reader handed over, so a test can say which are absent. */
type Injection = { messageId?: string; keys?: string[] } & Pick<AgentInboxInjectionInput, 'text'>

function makeDeps(
  cloud: FakeCloud,
  overrides: Partial<AgentInboxReaderDeps> = {},
): { deps: AgentInboxReaderDeps; injections: Injection[]; wakes: string[] } {
  const injections: Injection[] = []
  const wakes: string[] = []
  const deps: AgentInboxReaderDeps = {
    accessToken: 'owner-token',
    inject: async (input) => {
      injections.push({ messageId: input.sourceMessageId, text: input.text, keys: Object.keys(input) })
      return 'accepted' as AgentInboxInjectionVerdict
    },
    wake: (agentUserId) => { wakes.push(agentUserId) },
    fetchUnread: cloud.fetchUnread,
    markRead: cloud.markRead,
    failureAutoReply: async () => true,
    ...overrides,
  }
  return { deps, injections, wakes }
}

/** P-E4 的段级断言:每条消息在合并输入里保有**自己**的 msg id 段(<gugu_delivery … msg="msg:<id>" …>)。 */
function assertPerMessageAttribution(text: string, ids: string[]): void {
  const segments = text.split('<gugu_delivery ').slice(1)
  if (segments.length !== ids.length) {
    throw new Error(`expected ${ids.length} envelope segments, got ${segments.length}`)
  }
  for (const id of ids) {
    const segment = segments.find((candidate) => candidate.includes(`msg="msg:${id}"`))
    if (!segment) throw new Error(`no segment carries msg:${id}`)
    for (const attr of ['route="chat"', 'from_id="user:', 'chat="', 'at="']) {
      if (!segment.includes(attr)) throw new Error(`segment msg:${id} lost its ${attr} fact`)
    }
  }
}

// Model the host's durable failed-source membership without writing a false agent read.
function installTerminalRejections(deps: AgentInboxReaderDeps) {
  deps.queuesInbox ??= () => true
  const rejected = new Map<string, Set<string>>()
  const previous = deps.claimedSources
  const record = deps.recordFailure
  deps.recordFailure = vi.fn(async (input, cause) => {
    await record?.(input, cause)
    const ids = rejected.get(input.agentUserId) ?? new Set<string>()
    for (const source of input.sources ?? []) ids.add(source.row.id)
    rejected.set(input.agentUserId, ids)
  })
  deps.claimedSources = async (agent, ids) => new Map([
    ...await previous?.(agent, ids) ?? [],
    ...ids.filter(id => rejected.get(agent)?.has(id)).map(id => [id, false] as const),
  ])
  return rejected
}
function makeTerminalDeps(cloud: FakeCloud, overrides: Partial<AgentInboxReaderDeps> = {}) {
  const rig = makeDeps(cloud, { postDisclosure: async () => {}, ...overrides })
  installTerminalRejections(rig.deps)
  return rig
}

describe('archived session admission', () => {
  const chat = '00000000-0000-4000-8000-000000000074'
  const start = '2026-10-28T09:00:00Z'
  const end = '2026-10-28T09:01:00Z'
  const restored: SessionArchivalState = { sessionId: 's', revision: 2, archivedAt: null,
    intervals: [{ id: 'interval', archivedAt: start, restoredAt: end }] }
  const row = (seq: number, at: string): CloudRow => ({ chatId: chat,
    id: `10000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, seq,
    senderUserId: HUMAN, senderType: 'human', content: `Archive marker ${seq}`, createdAt: at })
  const cloudForArchive = () => { const cloud = new FakeCloud(); cloud.addChat(chat, 'dm'); cloud.join(chat, AGENT); return cloud }

  it('does not pull, inject, mark read or wake an archived recipient', async () => {
    const cloud = cloudForArchive(); cloud.post(row(1, start))
    const fetchUnread = vi.fn(cloud.fetchUnread)
    const { deps, injections, wakes } = makeDeps(cloud, { fetchUnread, sessionArchival: () => ({ ...restored, archivedAt: start }) })
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 0, verdict: 'not-now' })
    expect(fetchUnread).not.toHaveBeenCalled(); expect(injections).toEqual([]); expect(wakes).toEqual([]); expect(cloud.markReadCalls).toEqual([])
  })

  it('re-pulls a row fetched before sync, then trusts cloud admission despite a fast device clock', async () => {
    const cloud = cloudForArchive()
    cloud.post(row(1, start))
    let synced = false
    const { deps, injections } = makeDeps(cloud, {
      sessionArchival: () => ({ ...restored, cloudRevision: synced ? restored.revision : -1 }),
      fetchUnread: async input => { synced = true; return cloud.fetchUnread(input) },
    })
    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow('archival changed')
    expect(cloud.markReadCalls).toEqual([])
    await pullAgentInbox(AGENT, deps)
    expect(injections.map(input => input.messageId)).toEqual([row(1, start).id])
  })

  it('scans an entirely suppressed page and admits the new message after it without fake read receipts', async () => {
    const cloud = cloudForArchive()
    for (let seq = 1; seq <= 160; seq++) cloud.post(row(seq, start))
    cloud.post(row(161, end))
    const { deps, injections, wakes } = makeDeps(cloud, { sessionArchival: () => restored })
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ pulled: 161, injected: 1 })
    expect(injections.map((input) => input.messageId)).toEqual([row(161, end).id])
    expect(cloud.markReadCalls).toEqual([{ chatId: chat, messageId: row(161, end).id }])
    expect(wakes).toEqual([])
  })

  it('rechecks an archive committed while message preparation was in flight', async () => {
    const cloud = cloudForArchive(); cloud.addChat(chat, 'group'); cloud.post(row(1, end))
    let state = restored
    const { deps, injections, wakes } = makeDeps(cloud, { sessionArchival: () => state,
      deliveryTiming: async () => { state = { ...restored, archivedAt: '2026-10-28T09:02:00Z' }; return null } })
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 0, verdict: 'not-now' })
    expect(injections).toEqual([]); expect(wakes).toEqual([]); expect(cloud.markReadCalls).toEqual([])
  })

  it('honors a persisted refusal ID when the repeated envelope has a different timestamp', async () => {
    const cloud = cloudForArchive(); cloud.post(row(1, end)); cloud.post(row(2, end))
    const sessionMessageRefused = vi.fn(async (_agent: string, id: string) => id === row(1, end).id)
    const { deps, injections } = makeDeps(cloud, { sessionArchival: () => ({ ...restored, intervals: [] }), sessionMessageRefused })
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ pulled: 2, injected: 1 })
    expect(injections.map((entry) => entry.messageId)).toEqual([row(2, end).id])
    expect(cloud.markReadCalls).toEqual([{ chatId: chat, messageId: row(2, end).id }])
    expect(sessionMessageRefused).toHaveBeenCalledWith(AGENT, row(1, end).id, end, undefined)
  })

  it('admits a new session normally when it has no archive intervals', async () => {
    const cloud = cloudForArchive(); cloud.post(row(1, start))
    const { deps, injections } = makeDeps(cloud, { sessionArchival: () => ({ ...restored, revision: 0, intervals: [] }) })
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 1 })
    expect(injections).toHaveLength(1)
  })
})

describe('an enqueuing host (session-life)', () => {
  const chat = '00000000-0000-4000-8000-000000000075'
  const row = (seq: number): CloudRow => ({ chatId: chat, id: `20000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, seq,
    senderUserId: HUMAN, senderType: 'human', content: `Queued ${seq}`, createdAt: '2026-10-31T09:00:00Z' })
  const cloudWith = (...seqs: number[]) => {
    const cloud = new FakeCloud(); cloud.addChat(chat, 'dm'); cloud.join(chat, AGENT)
    for (const seq of seqs) cloud.post(row(seq))
    return cloud
  }

  it('hands each unit over with the rows it settles and leaves them unread until the host marks them', async () => {
    const cloud = cloudWith(1, 2)
    const handed: AgentInboxInjectionInput[] = []
    const { deps } = makeDeps(cloud, { inject: async (input) => { handed.push(input); return 'enqueued' } })
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ pulled: 2, injected: 2, verdict: 'enqueued' })
    expect(handed.flatMap((input) => (input.sources ?? []).map((source) => source.row.id))).toEqual([row(1).id, row(2).id])
    expect(cloud.markReadCalls).toEqual([])
    await markInboxRowsRead(AGENT, handed.flatMap((input) => input.sources ?? []), deps, () => {})
    expect(cloud.markReadCalls).toEqual([{ chatId: chat, messageId: row(1).id }, { chatId: chat, messageId: row(2).id }])
  })

  // A read receipt the host writes after acceptance runs outside any pull, and the real host (session-life) does not wait
  // for it. A network error or 5xx is said again by the row's owner, a bounded number of times, without any pull.
  describe('a failed host read receipt', () => {
    const host = (cloud: FakeCloud, markRead: AgentInboxReaderDeps['markRead']) => {
      const accepted = new Set<string>()
      const delivered: string[] = []
      let pulls = 0
      const { deps } = makeDeps(cloud, {
        markRead,
        fetchUnread: async (input) => { pulls += 1; return cloud.fetchUnread(input) },
        // The host delivers a new row once; for every accepted row (new, or seen again) it writes the receipt without waiting.
        inject: async (input) => {
          const sources = input.sources ?? []
          for (const source of sources) if (!accepted.has(source.row.id)) { accepted.add(source.row.id); delivered.push(source.row.id) }
          const mark = (): void => void markInboxRowsRead(AGENT, sources, deps, mark).catch(() => undefined)
          mark()
          return 'enqueued'
        },
      })
      return { deps, delivered, pulls: () => pulls }
    }
    // What the real marker throws: supabase-js answers a request that got no response with status 0 and only the transport
    // error's text (here the egress's own error), so the error object itself is gone.
    const failing = (status: number | 'network') => status === 'network'
      ? Object.assign(new Error('EgressError: egress connect: cloud.example'), { status: 0 })
      : Object.assign(new Error('mark_read_on_deliver failed'), { status })

    it('is written again without another message or another pull, and the row is delivered once', async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1)
        let failNext = true
        const { deps, delivered, pulls } = host(cloud, async (input) => {
          if (failNext) { failNext = false; throw failing('network') }
          await cloud.markRead(input)
        })
        await pullAgentInbox(AGENT, deps)
        await vi.advanceTimersByTimeAsync(0)
        expect(cloud.readRows.has(`${row(1).id}:${AGENT}`)).toBe(false)
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.waitFor(() => expect(cloud.readRows.has(`${row(1).id}:${AGENT}`)).toBe(true))
        expect(delivered).toEqual([row(1).id])
        expect(pulls()).toBe(1)
      } finally { vi.useRealTimers() }
    })

    it('a receipt that keeps failing with a 5xx is said again a bounded number of times', async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1)
        let said = 0
        const { deps, delivered, pulls } = host(cloud, async () => { said += 1; throw failing(503) })
        await pullAgentInbox(AGENT, deps)
        await vi.advanceTimersByTimeAsync(60_000)
        // The first time, then once per backoff round (1, 2, 4, 8, 16 s), then nothing more.
        expect(said).toBe(1 + 5)
        expect(pulls()).toBe(1)
        // Reported once more while it is spent (a duplicate of the same row, a late answer): that once, no new budget.
        let again = 0
        await markInboxRowsRead(AGENT, [{ row: row(1) }] as never, deps, () => { again += 1 }).catch(() => undefined)
        await vi.advanceTimersByTimeAsync(60_000)
        expect([said, again]).toEqual([1 + 5 + 1, 0])
        // A spent debt is forgotten after ten minutes, with nothing else happening: reported then, it is retried again.
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        await markInboxRowsRead(AGENT, [{ row: row(1) }] as never, deps, () => { again += 1 }).catch(() => undefined)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(again).toBe(1)
        expect(delivered).toEqual([row(1).id])
      } finally { vi.useRealTimers() }
    })

    it("one row's receipt landing does not cancel another row's owed retry", async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1, 2)
        let failFirst = true
        const { deps } = makeDeps(cloud, { markRead: async (input) => {
          if (input.messageId === row(1).id && failFirst) { failFirst = false; throw failing(503) }
          await cloud.markRead(input)
        } })
        const source = (seq: number) => [{ row: row(seq) }] as never
        const first = (): void => void markInboxRowsRead(AGENT, source(1), deps, first).catch(() => undefined)
        first()
        await vi.advanceTimersByTimeAsync(0)
        await markInboxRowsRead(AGENT, source(2), deps, () => {})
        expect(cloud.readRows.has(`${row(2).id}:${AGENT}`)).toBe(true)
        expect(cloud.readRows.has(`${row(1).id}:${AGENT}`)).toBe(false)
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.waitFor(() => expect(cloud.readRows.has(`${row(1).id}:${AGENT}`)).toBe(true))
      } finally { vi.useRealTimers() }
    })

    it('a row whose retry throws does not keep the others from being said, and is itself said again', async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1, 2)
        let failing503 = true
        const { deps } = makeDeps(cloud, { markRead: async (input) => {
          if (failing503) throw failing(503)
          await cloud.markRead(input)
        } })
        const source = (seq: number) => [{ row: row(seq) }] as never
        let thrown = 0
        const first = (): void => { if (thrown++ === 0) throw new Error('database is locked'); void markInboxRowsRead(AGENT, source(1), deps, first).catch(() => undefined) }
        void markInboxRowsRead(AGENT, source(1), deps, first).catch(() => undefined)
        const second = (): void => void markInboxRowsRead(AGENT, source(2), deps, second).catch(() => undefined)
        second()
        await vi.advanceTimersByTimeAsync(0)
        failing503 = false
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.waitFor(() => expect(cloud.readRows.has(`${row(2).id}:${AGENT}`)).toBe(true))
        expect(cloud.readRows.has(`${row(1).id}:${AGENT}`)).toBe(false)
        await vi.advanceTimersByTimeAsync(2_000)
        await vi.waitFor(() => expect(cloud.readRows.has(`${row(1).id}:${AGENT}`)).toBe(true))
      } finally { vi.useRealTimers() }
    })

    it("a row that ran out of retries leaves a later row its own full count, and a row that lands leaves another's count alone", async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1, 2, 3)
        const said = new Map<string, number>()
        let secondFails = true
        const { deps } = makeDeps(cloud, { markRead: async (input) => {
          said.set(input.messageId, (said.get(input.messageId) ?? 0) + 1)
          if (input.messageId === row(1).id) throw failing(503)
          if (input.messageId === row(2).id && secondFails) { secondFails = false; throw failing(503) }
          await cloud.markRead(input)
        } })
        const source = (seq: number) => [{ row: row(seq) }] as never
        const say = (seq: number) => { const again = (): void => void markInboxRowsRead(AGENT, source(seq), deps, again).catch(() => undefined); again() }
        say(1)
        // While the first is still owed, eight others land: its backoff is not started over (1 + 5 in all, no more).
        for (let n = 0; n < 8; n++) { await vi.advanceTimersByTimeAsync(500); await markInboxRowsRead(AGENT, source(3), deps, () => {}) }
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        expect(said.get(row(1).id)).toBe(1 + 5)
        // The first ran out. A row accepted afterwards that fails once is said again after a second, as any row is.
        say(2)
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.waitFor(() => expect(cloud.readRows.has(`${row(2).id}:${AGENT}`)).toBe(true))
        expect(said.get(row(2).id)).toBe(2)
      } finally { vi.useRealTimers() }
    })

    it('a debt that ran out before a sign-out has its full count again after it, and a reply from before it schedules nothing', async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1)
        let said = 0, fail = true
        let release: (() => void) | undefined
        const { deps } = makeDeps(cloud, { markRead: async (input) => {
          said += 1
          if (release === undefined && said === 8) await new Promise<void>(resolve => { release = resolve })
          if (fail) throw failing(503)
          await cloud.markRead(input)
        } })
        const source = [{ row: row(1) }] as never
        const say = (): void => void markInboxRowsRead(AGENT, source, deps, say).catch(() => undefined)
        say()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(said).toBe(1 + 5)
        forgetInboxReceiptDebts()
        // The next sign-in's sweep says it; it fails once and is said again after a second.
        say()
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.waitFor(() => expect(said).toBe(8))
        // That one is still in flight when the account signs out: its failure, arriving later, schedules nothing.
        forgetInboxReceiptDebts()
        release!()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(said).toBe(8)
        fail = false
      } finally { vi.useRealTimers() }
    })

    it('a sign-out while the first row of a batch is in flight stops the batch: the second row is not said', async () => {
      const cloud = cloudWith(1, 2)
      const asked: string[] = []
      let landed: (() => void) | undefined
      const { deps } = makeDeps(cloud, { markRead: async (input) => {
        asked.push(input.messageId)
        if (asked.length === 1) await new Promise<void>(resolve => { landed = resolve })
        await cloud.markRead(input)
      } })
      const work = markInboxRowsRead(AGENT, [{ row: row(1) }, { row: row(2) }] as never, deps, () => {})
      await vi.waitFor(() => expect(landed).toBeDefined())
      forgetInboxReceiptDebts()
      landed!()
      await expect(work).rejects.toThrow(/signed out/)
      expect(asked).toEqual([row(1).id])
    })

    it('a refusal that is neither a network error nor a 5xx is not retried', async () => {
      vi.useFakeTimers()
      try {
        const cloud = cloudWith(1)
        const { deps, pulls } = host(cloud, async () => { throw failing(403) })
        await pullAgentInbox(AGENT, deps)
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        expect(pulls()).toBe(1)
      } finally { vi.useRealTimers() }
    })
  })

  it('a rejected row is terminal while earlier queued rows remain unread', async () => {
    const cloud = cloudWith(1, 2)
    cloud.post({ ...row(3), id: `msg:${row(3).id}` })
    const held = new Map<string, boolean>()
    const marked: string[] = []
    const postDisclosure = vi.fn(async () => {})
    const { deps } = makeDeps(cloud, {
      inject: async (input) => { for (const source of input.sources ?? []) held.set(source.row.id, true); return 'enqueued' },
      markRead: async ({ messageId }) => { marked.push(messageId) },
      postDisclosure,
      recordFailure: async input => { for (const source of input.sources ?? []) held.set(source.row.id, false) },
      claimedSources: (_agent, ids) => new Map(ids.filter((id) => held.has(id)).map((id) => [id, held.get(id)!])),
    })
    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow()
    await pullAgentInbox(AGENT, deps)
    expect(marked).toEqual([])
    expect(held.get(`msg:${row(3).id}`)).toBe(false)
    expect(postDisclosure).toHaveBeenCalledOnce()
  })

  it('an unknown outcome is said truthfully, then closed and never read; a retained one is said and stays open', async () => {
    const cloud = cloudWith(1, 2)
    const said: Array<{ reason: string }> = []
    const marked: string[] = [], closed: unknown[] = []
    const { deps } = makeDeps(cloud, { postDisclosure: async (row) => { said.push({ reason: row.reason }) }, markRead: async ({ messageId }) => { marked.push(messageId) },
      closeRows: async (input) => { closed.push(input) } })
    const source = (seq: number) => ({ row: { ...row(seq), chatKind: 'dm', chatPublicId: null, chatName: null, chatCreatorUserId: null, listenMode: 'active',
      notificationLevel: 'all', lastReadSeq: 0, senderType: 'human', senderDisplayName: null, senderGuguNumber: null, contentType: 'text', toUserIds: null,
      isWhisper: false, replyToMessageId: null, replyToSenderUserId: null, replyToContent: null, threadRootId: null, isThreadRoot: false } as AgentInboxUnreadRow })
    await discloseInboxRowsFailed(AGENT, [source(1)], deps, { kind: 'unknown' })
    await discloseInboxRowsFailed(AGENT, [source(2)], deps, { kind: 'retained' })
    expect(said.map((entry) => entry.reason)).toEqual(['outcomeUnknown', 'notAdmitted'])
    expect(marked).toEqual([])
    expect(closed).toEqual([{ agentUserId: AGENT, messageIds: [row(1).id], reason: 'unknown' }])
  })

  it('a sign-out while the chat is still being told ends that work: no close is said after it', async () => {
    vi.useFakeTimers()
    try {
      const cloud = cloudWith(1)
      let closes = 0
      let told: (() => void) | undefined
      const { deps } = makeDeps(cloud, {
        postDisclosure: () => new Promise<void>(resolve => { told = resolve }),
        closeRows: async () => { closes += 1; throw Object.assign(new Error('agent_inbox_mark failed'), { status: 503 }) },
      })
      const work = discloseInboxRowsFailed(AGENT, [{ row: row(1) } as never], deps, { kind: 'unknown' })
      await vi.waitFor(() => expect(told).toBeDefined())
      forgetInboxReceiptDebts()
      told!()
      await work
      await vi.advanceTimersByTimeAsync(60_000)
      expect(closes).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('a close that failed on a 5xx is said again without a pull: a closed row would never be pulled back', async () => {
    vi.useFakeTimers()
    try {
      const cloud = cloudWith(1)
      const closed: string[] = []
      let fail = true
      const { deps } = makeDeps(cloud, { postDisclosure: async () => {}, closeRows: async ({ messageIds }) => {
        if (fail) { fail = false; throw Object.assign(new Error('agent_inbox_mark failed'), { status: 503 }) }
        closed.push(...messageIds)
      } })
      await discloseInboxRowsFailed(AGENT, [{ row: row(1) } as never], deps, { kind: 'unknown' })
      expect(closed).toEqual([])
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => expect(closed).toEqual([row(1).id]))
    } finally { vi.useRealTimers() }
  })

  // A desktop session agent's rows are read once it accepts them; the turn it then ran failing is that turn's failure.
  it('a turn that failed after its rows were accepted is said as failed, with the reason the runtime gave, and touches no read marker', async () => {
    const cloud = cloudWith(1)
    const said: Array<{ reason: string; chatId: string; turn: boolean; detail?: string }> = []
    const marked: string[] = []
    const { deps } = makeDeps(cloud, { postDisclosure: async (row) => { said.push({ reason: row.reason, chatId: row.chatId, turn: row.key.startsWith('turn-failure:'), detail: row.detail }) }, markRead: async ({ messageId }) => { marked.push(messageId) } })
    const source = { row: { ...row(1), chatKind: 'group', chatPublicId: null, chatName: null, chatCreatorUserId: null, listenMode: 'active',
      notificationLevel: 'all', lastReadSeq: 0, senderType: 'human', senderDisplayName: null, senderGuguNumber: null, contentType: 'text', toUserIds: [AGENT],
      isWhisper: false, replyToMessageId: null, replyToSenderUserId: null, replyToContent: null, threadRootId: null, isThreadRoot: false } as AgentInboxUnreadRow }
    const disclosure = await discloseInboxRowsFailed(AGENT, [source], deps, { kind: 'turnFailed', cause: { name: 'WireError', message: 'The Claude Agent process exited unexpectedly' } })
    expect(disclosure).toEqual({ said: true, reason: 'generic' })
    // Unclassified, so the row says the agent's own error as it was given.
    expect(said).toEqual([{ reason: 'generic', chatId: row(1).chatId, turn: true, detail: 'The Claude Agent process exited unexpectedly' }])
    expect(marked).toEqual([])
  })

  // A failure row is public: about whispers alone it would tell the chat who was whispered to (the #1247 rule for undelivered).
  it('a failed batch of whispers posts no public row and is left to the owner; a batch with a public message still says it', async () => {
    const cloud = cloudWith(1, 2)
    const said: Array<{ reason: string }> = []
    const { deps } = makeDeps(cloud, { postDisclosure: async (row) => { said.push({ reason: row.reason }) } })
    const source = (seq: number, isWhisper: boolean) => ({ row: { ...row(seq), chatKind: 'group', chatPublicId: null, chatName: null, chatCreatorUserId: null, listenMode: 'active',
      notificationLevel: 'all', lastReadSeq: 0, senderType: 'human', senderDisplayName: null, senderGuguNumber: null, contentType: 'text', toUserIds: [AGENT],
      isWhisper, replyToMessageId: null, replyToSenderUserId: null, replyToContent: null, threadRootId: null, isThreadRoot: false } as AgentInboxUnreadRow })
    await discloseInboxRowsFailed(AGENT, [source(1, true)], deps, { kind: 'failed', cause: new Error('fetch failed') })
    expect(said).toEqual([])
    await discloseInboxRowsFailed(AGENT, [source(1, true), source(2, false)], deps, { kind: 'failed', cause: new Error('fetch failed') })
    expect(said).toEqual([{ reason: 'network' }])
  })

  // session-life reports a failed row with a serialized cause ({ name, message }, not an Error); the disclosure returns what
  // it did, so the unit's delivery command records the same reason (#1264 评审①: it used to be dropped as generic).
  it('a session-life failure is classified from its serialized cause and returned to settle the unit', async () => {
    const cloud = cloudWith(1, 2)
    const said: Array<{ reason: string }> = []
    const { deps } = makeDeps(cloud, { postDisclosure: async (row) => { said.push({ reason: row.reason }) } })
    const source = (seq: number, isWhisper: boolean) => ({ row: { ...row(seq), chatKind: 'group', chatPublicId: null, chatName: null, chatCreatorUserId: null, listenMode: 'active',
      notificationLevel: 'all', lastReadSeq: 0, senderType: 'human', senderDisplayName: null, senderGuguNumber: null, contentType: 'text', toUserIds: [AGENT],
      isWhisper, replyToMessageId: null, replyToSenderUserId: null, replyToContent: null, threadRootId: null, isThreadRoot: false } as AgentInboxUnreadRow })
    await expect(discloseInboxRowsFailed(AGENT, [source(1, true)], deps, { kind: 'failed', cause: { name: 'Error', message: "You've hit your weekly limit" } }))
      .resolves.toEqual({ said: false, reason: 'weeklyQuota' })
    await expect(discloseInboxRowsFailed(AGENT, [source(2, false)], deps, { kind: 'failed', cause: { name: 'TypeError', message: 'fetch failed' } }))
      .resolves.toEqual({ said: true, reason: 'network' })
    expect(said).toEqual([{ reason: 'network' }])
    // A failed row with no cause to act on (an archive) never reached the agent: said as not delivered.
    await expect(discloseInboxRowsFailed(AGENT, [source(2, false)], deps, { kind: 'failed', cause: { name: 'SessionArchived', message: 'Session is archived' } }))
      .resolves.toEqual({ said: true, reason: 'deliveryRejected' })
    // An archive that removed the identity: neither the row nor the close may land, and the failure still settles.
    const removed = makeDeps(cloud, {
      postDisclosure: async () => { throw new Error('HTTP 403') },
      markRead: async () => { throw new Error('not authorized to mark read') },
      closeRows: async () => { throw new Error('not authorized to mark the inbox') },
    })
    let marks = 0
    const counting = makeDeps(cloud, { postDisclosure: async () => {}, markRead: async () => { marks += 1 } })
    await discloseInboxRowsFailed(AGENT, [source(2, false)], counting.deps, { kind: 'failed', cause: { name: 'SessionArchived', message: 'Session is archived' } })
    expect(marks).toBe(0) // A failed row never reached the agent: it is not an agent read.
    await expect(discloseInboxRowsFailed(AGENT, [source(2, false)], removed.deps, { kind: 'failed', cause: { name: 'SessionArchived', message: 'Session is archived' } }))
      .resolves.toEqual({ said: false, reason: 'deliveryRejected' })
    await expect(discloseInboxRowsFailed(AGENT, [source(2, false)], removed.deps, { kind: 'unknown' }))
      .resolves.toEqual({ said: false, reason: 'outcomeUnknown' })
  })

  it('a claimed row that already ended (failed / unknown) does not hold back a skipped row behind it', async () => {
    const cloud = cloudWith(1)
    cloud.post({ ...row(2), id: `msg:${row(2).id}` })
    const marked: string[] = []
    const { deps } = makeTerminalDeps(cloud, { inject: async () => 'enqueued', markRead: async ({ messageId }) => { marked.push(messageId) },
      claimedSources: (_agent, ids) => new Map(ids.filter((id) => id === row(1).id).map((id) => [id, false])) })
    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow()
    expect(marked).toEqual([])
  })

  it('leaves rows the host already holds out of every later unit (frozen batches never overlap)', async () => {
    const cloud = cloudWith(1, 2)
    const handed: AgentInboxInjectionInput[] = []
    const { deps } = makeDeps(cloud, {
      inject: async (input) => { handed.push(input); return 'enqueued' },
      claimedSources: (_agent, ids) => new Map(ids.filter((id) => id === row(1).id).map((id) => [id, true])),
    })
    await pullAgentInbox(AGENT, deps)
    expect(handed.flatMap((input) => (input.sources ?? []).map((source) => source.row.id))).toEqual([row(2).id])
  })
})

beforeEach(() => {
  resetAgentInboxReaderStateForTests()
})

describe('inbox batch request budgets', () => {
  const chatId = '60000000-0000-4000-8000-000000000001'
  const thread = (index: number) => `61000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  const seed = 'BATCH-THREAD-CONTEXT'

  function batch(roots: number[], timing: AgentInboxDeliveryTiming = 'idle-only') {
    const cloud = new FakeCloud()
    cloud.addChat(chatId, 'dm')
    cloud.join(chatId, AGENT)
    const append = (seq: number, root: number) => cloud.post({
      chatId, id: `62000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, seq,
      senderUserId: HUMAN, senderType: 'human', content: `Batch message ${seq}`, threadRootId: thread(root),
    })
    roots.forEach((root, index) => append(index + 1, root))
    const fetchThreadMessages = vi.fn(async () => [{ senderUserId: HUMAN, content: seed, createdAt: cloud.now }])
    const resolveGuguIds = vi.fn(async () => new Map([[HUMAN, { guguNumber: 1001, displayName: 'Ada' }]]))
    const d = makeDeps(cloud, { fetchThreadMessages, resolveGuguIds, deliveryTiming: () => timing, postDisclosure: async () => {} })
    return { ...d, append, fetchThreadMessages, resolveGuguIds }
  }

  it('t1: fetches one seed for three idle admissions and attaches it only to the first', async () => {
    const d = batch([1, 1, 1])
    expect(await pullAgentInbox(AGENT, d.deps)).toMatchObject({ injected: 3, verdict: 'accepted' })
    expect({ fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length,
      contexts: d.injections.map((entry) => entry.text.includes(seed)) })
      .toEqual({ fetches: 1, identities: 1, contexts: [true, false, false] })
  })

  it('t2: attaches one seed when the three rows share a next-tool-call unit', async () => {
    const d = batch([1, 1, 1], 'next-tool-call')
    await pullAgentInbox(AGENT, d.deps)
    expect(d.injections).toHaveLength(1)
    expect({ fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length,
      contexts: d.injections[0]!.text.split(seed).length - 1 }).toEqual({ fetches: 1, identities: 1, contexts: 1 })
  })

  it('t3: fetches one seed for each of two threads in the same batch', async () => {
    const d = batch([1, 1, 2, 2])
    await pullAgentInbox(AGENT, d.deps)
    expect({ fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length,
      contexts: d.injections.map((entry) => entry.text.includes(seed)) })
      .toEqual({ fetches: 2, identities: 2, contexts: [true, false, true, false] })
  })

  it('t4: a settled thread needs no seed requests in the next batch', async () => {
    const d = batch([1, 1, 1])
    await pullAgentInbox(AGENT, d.deps)
    d.fetchThreadMessages.mockClear()
    d.resolveGuguIds.mockClear()
    d.injections.length = 0
    d.append(4, 1)
    await pullAgentInbox(AGENT, d.deps)
    expect(d.fetchThreadMessages).not.toHaveBeenCalled()
    expect(d.resolveGuguIds).not.toHaveBeenCalled()
    expect(d.injections.map((entry) => entry.text.includes(seed))).toEqual([false])
  })

  it('t5: a rejected admission leaves bootstrap uncommitted so a later item fetches once again', async () => {
    const d = batch([1, 1, 1])
    installTerminalRejections(d.deps)
    const inject = d.deps.inject
    d.deps.inject = async () => { throw new Error('admission rejected') }
    await expect(pullAgentInbox(AGENT, d.deps)).rejects.toThrow('admission rejected')
    const first = { fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length }
    d.fetchThreadMessages.mockClear()
    d.resolveGuguIds.mockClear()
    d.deps.inject = inject
    d.append(4, 1)
    await pullAgentInbox(AGENT, d.deps)
    expect({ first, second: { fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length },
      contexts: d.injections.map((entry) => entry.text.includes(seed)) })
      .toEqual({ first: { fetches: 1, identities: 1 }, second: { fetches: 1, identities: 1 }, contexts: [true] })
  })

  it('a rejected first queued item passes the uncommitted thread seed to the next item without refetching', async () => {
    const d = batch([1, 1, 1])
    installTerminalRejections(d.deps)
    const inject = d.deps.inject
    d.deps.inject = async input => {
      if (input.sources?.[0]?.row.seq === 1) throw new Error('bad first item')
      return inject(input)
    }
    await expect(pullAgentInbox(AGENT, d.deps)).rejects.toThrow('bad first item')
    expect(d.injections.map(entry => entry.text.includes(seed))).toEqual([true, false])
    expect(d.fetchThreadMessages).toHaveBeenCalledTimes(1)
    expect(d.resolveGuguIds).toHaveBeenCalledTimes(1)
  })

  it('t6: a failed fetch is tried once this batch and retried for the next batch', async () => {
    const d = batch([1, 1, 1])
    d.fetchThreadMessages.mockRejectedValue(new Error('thread unavailable'))
    await pullAgentInbox(AGENT, d.deps)
    const first = { fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length,
      contexts: d.injections.map((entry) => entry.text.includes(seed)) }
    d.fetchThreadMessages.mockClear()
    d.fetchThreadMessages.mockResolvedValue([{ senderUserId: HUMAN, content: seed, createdAt: '2026-08-29T00:00:00Z' }])
    d.injections.length = 0
    d.append(4, 1)
    await pullAgentInbox(AGENT, d.deps)
    expect({ first, second: { fetches: d.fetchThreadMessages.mock.calls.length, identities: d.resolveGuguIds.mock.calls.length,
      contexts: d.injections.map((entry) => entry.text.includes(seed)) } })
      .toEqual({ first: { fetches: 1, identities: 0, contexts: [false, false, false] }, second: { fetches: 1, identities: 1, contexts: [true] } })
  })

  function appBatch(timing: AgentInboxDeliveryTiming) {
    const key = '63000000-0000-4000-8000-000000000001'
    const rows = [1, 2].map((seq) => appInboxUnreadRow('notes', {
      key, seq, actor_user_id: HUMAN, actor_name: 'Ada', actor_is_agent: false, created_at: '2026-08-29T00:00:00Z',
      ref: `note:${key}`, context: 'A note', arrival: 'Answer with notes__reply.', content: `App message ${seq}`,
    }))
    const ackApp = vi.fn(async () => {})
    const d = makeDeps(new FakeCloud(), { fetchAppUnread: async () => rows, ackApp, deliveryTiming: () => timing })
    return { ...d, key, ackApp }
  }

  it('f1: acknowledges only the maximum App sequence in a merged admission', async () => {
    const d = appBatch('next-tool-call')
    await pullAgentInbox(AGENT, d.deps)
    expect(d.injections).toHaveLength(1)
    expect(d.ackApp.mock.calls).toEqual([[{ source: 'notes', agentUserId: AGENT, key: d.key, seq: 2 }]])
  })

  it('f2: idle App admissions still acknowledge each admitted row immediately', async () => {
    const d = appBatch('idle-only')
    await pullAgentInbox(AGENT, d.deps)
    expect(d.injections).toHaveLength(2)
    expect(d.ackApp.mock.calls).toEqual([
      [{ source: 'notes', agentUserId: AGENT, key: d.key, seq: 1 }], [{ source: 'notes', agentUserId: AGENT, key: d.key, seq: 2 }],
    ])
  })
})

// 「这条消息唤醒谁」不在 reader 里:那是云端 chat.message_wakes_agent 一处的事(push 与 pull 共用),
// 真值表与 push≡pull 的对账在 tests/integration/service/agentWakePredicate6077.test.ts。
// 这里只留 reader 自己的行为:RPC 交来的每一行都注入。
describe('reader 对 RPC 交来的行不做资格判断', () => {
  const base: AgentInboxUnreadRow = {
    chatId: '00000000-0000-4000-8000-000000000001', chatKind: 'group', clientMessageId: null, chatPublicId: 1, chatName: 'g', chatCreatorUserId: HUMAN,
    listenMode: 'active', notificationLevel: 'all', lastReadSeq: 0,
    id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', senderDisplayName: 'Ada',
    senderGuguNumber: null, content: 'hi', contentType: 'text', toUserIds: null, isWhisper: false,
    replyToMessageId: null, replyToSenderUserId: null, replyToContent: null,
    threadRootId: null, isThreadRoot: false, createdAt: '2026-08-29T10:00:00.000Z',
  }

  it('injects senderless system events once, under the system identity', async () => {
    const rows: AgentInboxUnreadRow[] = [
      { ...base, id: '10000000-0000-4000-8000-00000000001e', seq: 1, senderUserId: null, senderType: null, contentType: 'system', content: '已转为被动模式' },
      { ...base, id: '10000000-0000-4000-8000-000000000021', seq: 4, senderUserId: null, senderType: null, contentType: 'system', listenMode: 'passive', toUserIds: [AGENT] },
    ]
    const injected: AgentInboxInjectionInput[] = []
    const read = new Set<string>()
    const deps: AgentInboxReaderDeps = {
      accessToken: 'test',
      fetchUnread: async () => rows.filter((row) => !read.has(row.id)),
      inject: async (input) => { injected.push(input); return 'accepted' },
      markRead: async ({ messageId }) => { read.add(messageId) },
    }
    const result = await pullAgentInbox(AGENT, deps)
    expect(result).toMatchObject({ pulled: 2, injected: 2, verdict: 'accepted' })
    expect([...read]).toEqual(['10000000-0000-4000-8000-00000000001e', '10000000-0000-4000-8000-000000000021'])
    const delivered = injected.map((input) => input.text).join('\n')
    expect(delivered).toContain('from="Gugu" from_id="system:gugu"')
    expect(delivered).toContain('msg="msg:10000000-0000-4000-8000-00000000001e"')
    expect(delivered).not.toContain('user:null')
    // Nudge storms and a restarted reader use the existing exact read markers.
    await Promise.all([pullAgentInbox(AGENT, deps), pullAgentInbox(AGENT, deps)])
    resetAgentInboxReaderStateForTests()
    expect((await pullAgentInbox(AGENT, deps)).injected).toBe(0)
    expect(injected).toHaveLength(2)
  })

  it('delivers a group webhook row under the webhook, which is no address (#3934)', async () => {
    const hook = { id: '30000000-0000-4000-8000-000000000001', name: '部署告警' }
    const rows: AgentInboxUnreadRow[] = [
      { ...base, id: '10000000-0000-4000-8000-000000000031', senderUserId: null, senderType: null, contentType: 'text', content: '@Claude 部署失败', toUserIds: [AGENT], viaWebhook: hook },
    ]
    const injected: AgentInboxInjectionInput[] = []
    const deps: AgentInboxReaderDeps = {
      accessToken: 'test',
      fetchUnread: async () => rows,
      inject: async (input) => { injected.push(input); return 'accepted' },
      markRead: async () => {},
    }
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ pulled: 1, injected: 1, verdict: 'accepted' })
    const text = injected[0]!.text
    expect(text).toContain(`from="部署告警" from_id="webhook:${hook.id}" from_type="webhook"`)
    expect(text).not.toContain('user:null')
    expect(text).not.toContain('mode="notice"')
    expect(readDeliveryEnvelope(text)?.segments[0]?.facts).toMatchObject({ from: '部署告警', fromId: `webhook:${hook.id}`, fromType: 'webhook' })
  })

  it('a sender-less row is either a system notice or a webhook\'s message; anything else is refused', () => {
    const input = { guguUserId: AGENT, chatId: base.chatId, messageId: base.id, senderUserId: null, contentType: 'text', content: 'x', replyTo: null, threadRootId: null }
    const chat = { publicId: 1, name: 'g', kind: 'group' as const }
    expect(() => buildAgentDeliveryEnvelope(input, new Map(), chat, 'now')).toThrow('only a system or webhook chat message may omit its sender identity')
    expect(buildAgentDeliveryEnvelope({ ...input, viaWebhook: { id: 'h', name: 'CI' } }, new Map(), chat, 'now')).toContain('from_id="webhook:h"')
    // A real sender wins: the webhook column never renames a person.
    expect(buildAgentDeliveryEnvelope({ ...input, senderUserId: HUMAN, viaWebhook: { id: 'h', name: 'CI' } }, new Map(), chat, 'now')).toContain(`from_id="user:${HUMAN}"`)
  })

  it('agent_inbox_pull names the webhook beside its id; an id without its name is a broken row', () => {
    const row = { chat_id: 'c', id: '10000000-0000-4000-8000-000000000032', seq: 1, content: 'x', created_at: '2026-11-26T00:00:00Z',
      file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, sender_user_id: null }
    expect(unreadRowFromRpc(row).viaWebhook).toBeNull()
    expect(unreadRowFromRpc({ ...row, via_webhook: 'h', via_webhook_name: 'CI' }).viaWebhook).toEqual({ id: 'h', name: 'CI' })
    expect(() => unreadRowFromRpc({ ...row, via_webhook: 'h', via_webhook_name: null })).toThrow('webhook message without its webhook name')
  })

  // @@@5856 档位收成两档之后,字符串 'adaptive' 仍然躺在老设备的本地队列、未落地的组队
  // 蓝图和历史台账里。把它判成非法 ⇒ 它走的是 #1680 那条「本应解析成功却没成功」的
  // 异常通道(dev 下喷 stderr 、e2e 的 _mainProcessGuard 会据此报红),而它并不是异常。
  // 判据只看投递结果的话没有分辨力(未知值也保守回落 active),所以这一格同时盯住
  // 「有没有报异常」;阳控是一个真的未知值 —— 它必须报。
  it('老值 adaptive 当 active 接住,且不当成解析异常报', () => {
    const prevFlag = process.env.GUGU_DEV_FAIL_LOUD
    process.env.GUGU_DEV_FAIL_LOUD = '1'
    const seen: string[] = []
    const realError = console.error
    console.error = (...args: unknown[]) => { seen.push(args.map(String).join(' ')) }
    try {
      expect(resolveListenModeDefault('adaptive')).toBe('active')
      expect(resolveListenModeDefault('default')).toBe('active')
      expect(resolveListenModeDefault(null)).toBe('active')
      expect(seen, '老值不是异常,不该走 #1680 的 fail-loud 通道').toEqual([])
      // 阳控:探针确实能产出与期待相反的结果 —— 真正的未知值仍然报。
      expect(resolveListenModeDefault('bogus-tier')).toBe('active')
      expect(seen.join('\n')).toContain('resolveListenModeDefault unknown listen_mode value')
    } finally {
      console.error = realError
      if (prevFlag === undefined) delete process.env.GUGU_DEV_FAIL_LOUD
      else process.env.GUGU_DEV_FAIL_LOUD = prevFlag
    }
  })
})

describe('P-E4 离线追赶:未读行逐条受理,由队列 drain 合批', () => {
  it.each([null, 'thread-root'])('preserves body and mention context with thread %s', async (threadRootId) => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-00000000000c', 'dm')
    cloud.join('00000000-0000-4000-8000-00000000000c', AGENT)
    cloud.join('00000000-0000-4000-8000-00000000000c', HUMAN)
    cloud.post({
      chatId: '00000000-0000-4000-8000-00000000000c',
      id: '10000000-0000-4000-8000-000000000013',
      threadRootId,
      seq: 1,
      senderUserId: HUMAN,
      senderType: 'human',
      content: '@Codex 2 DM-MENTION-9440',
      toUserIds: [AGENT, OTHER_AGENT],
    })
    cloud.identities.set(OTHER_AGENT, { guguNumber: null, displayName: 'Codex 2', isAgent: true })
    const { deps, injections } = makeDeps(cloud, {
      fetchThreadMessages: async () => [{ senderUserId: HUMAN, content: 'Earlier thread context', createdAt: '2026-09-20T10:00:00Z' }],
    })

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 1, verdict: 'accepted' })
    expect(injections[0]!.text).toContain(
      '<message_context><![CDATA["@Codex 2" = user:agent-0000-0000-0000-000000000003 (agent)]]></message_context>',
    )
    expect(injections[0]!.text).toContain('<![CDATA[@Codex 2 DM-MENTION-9440]]>')
    expect(injections[0]!.text).not.toContain('scope=')
    expect(injections[0]!.text).not.toContain('send with session_message')
    expect(cloud.rows[0]!.content).toBe('@Codex 2 DM-MENTION-9440')
    if (threadRootId) expect(injections[0]!.text).toContain('<thread_context>')
  })

  // A quoted message names its sender, even when that is the receiving agent itself (its owner replying to what the agent
  // said): the transcript's delivery card shows that name, not a bare user id (gugu-dev#181).
  it('names the sender of the quoted message, the receiving agent included', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-00000000000d', 'group')
    cloud.join('00000000-0000-4000-8000-00000000000d', AGENT)
    cloud.join('00000000-0000-4000-8000-00000000000d', HUMAN)
    cloud.post({
      chatId: '00000000-0000-4000-8000-00000000000d', id: '10000000-0000-4000-8000-000000000019', seq: 1, senderUserId: HUMAN, senderType: 'human', content: '先不建', toUserIds: [AGENT],
      replyToMessageId: 'mine-1', replyToSenderUserId: AGENT, replyToContent: '要不要建 README？',
    })
    cloud.identities.set(AGENT, { guguNumber: 7, displayName: 'Claude 1', isAgent: true })
    const { deps, injections } = makeDeps(cloud)

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 1 })
    expect(readDeliveryEnvelope(injections[0]!.text)?.segments[0]?.facts?.replyTo).toMatchObject({ fromId: `user:${AGENT}`, from: expect.stringContaining('Claude 1') })
  })

  // The owner's own DM: the envelope states only that fact; <gugu_transport> says how to answer it (agent vs assistant).
  it.each([
    ['the owner in its own DM', 'dm', HUMAN, true],
    ['someone else in a DM', 'dm', OTHER_AGENT, false],
    ['the owner in a group', 'group', HUMAN, false],
  ] as const)('marks only %s as the owner\'s private chat', async (_case, kind, sender, ownDm) => {
    const chat = '00000000-0000-4000-8000-00000000001e'
    const cloud = new FakeCloud()
    cloud.addChat(chat, kind)
    cloud.join(chat, AGENT)
    cloud.join(chat, sender)
    cloud.post({ chatId: chat, id: '10000000-0000-4000-8000-00000000001e', seq: 1, senderUserId: sender, senderType: sender === HUMAN ? 'human' : 'agent', content: 'hi', toUserIds: [AGENT] })
    const { deps, injections } = makeDeps(cloud, { ownerUserId: HUMAN })
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 1 })
    const arrival = injections[0]!.text.match(/<arrival>(.*)<\/arrival>/)?.[1] ?? ''
    if (ownDm) {
      expect(arrival).toContain('Sent by your owner in your private chat with you')
      expect(arrival).not.toContain('message_send')
    } else expect(arrival).toContain('reply with message_send')
  })

  // #6835 悄悄话:库里的 is_whisper 行到信封上就是一格 whisper_to,agent 知道这句只有它和发信人看得见。
  it('marks a whisper with whisper_to naming its recipient, and an ordinary group line with nothing', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000010', 'group')
    cloud.join('00000000-0000-4000-8000-000000000010', AGENT)
    cloud.join('00000000-0000-4000-8000-000000000010', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000010', id: '10000000-0000-4000-8000-00000000001f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'psst', isWhisper: true, toUserIds: [AGENT] })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000010', id: '10000000-0000-4000-8000-000000000007', seq: 2, senderUserId: HUMAN, senderType: 'human', content: 'hello all', toUserIds: [AGENT] })
    const { deps, injections } = makeDeps(cloud)

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 2 })
    const [whisper, ordinary] = injections.map((injection) => injection.text)
    expect(whisper).toContain(`whisper_to="user:${AGENT}"`)
    expect(readDeliveryEnvelope(whisper!)?.segments[0]?.facts?.whisperTo).toBe(`user:${AGENT}`)
    expect(ordinary).not.toContain('whisper_to=')
  })

  it('tells the receiving agent that a mention of itself is itself — no route to message itself', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-00000000000e', 'group')
    cloud.join('00000000-0000-4000-8000-00000000000e', AGENT)
    cloud.join('00000000-0000-4000-8000-00000000000e', HUMAN)
    cloud.post({
      chatId: '00000000-0000-4000-8000-00000000000e',
      id: '10000000-0000-4000-8000-00000000001a',
      seq: 1,
      senderUserId: HUMAN,
      senderType: 'human',
      content: '@Codex 7 tell Codex 6 your lucky number',
      toUserIds: [AGENT],
    })
    cloud.identities.set(AGENT, { guguNumber: null, displayName: 'Codex 7', isAgent: true })
    const { deps, injections } = makeDeps(cloud)

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 1, verdict: 'accepted' })
    expect(injections[0]!.text).toContain(`"@Codex 7" = user:${AGENT} (agent, you)`)
    expect(injections[0]!.text).toContain('<![CDATA[@Codex 7 tell Codex 6 your lucky number]]>')
    expect(injections[0]!.text).not.toContain(`session_message to=user:${AGENT}`)
  })

  it('跨 ≥2 chat 的积压逐条 admission,游标推进到各 chat 的 max(seq)', async () => {
    const cloud = new FakeCloud()
    for (const chat of ['00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000006']) {
      cloud.addChat(chat, 'group')
      cloud.join(chat, AGENT, { listenMode: 'active' })
      cloud.join(chat, HUMAN)
    }
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'one' })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000010', seq: 2, senderUserId: HUMAN, senderType: 'human', content: 'two' })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000006', id: '10000000-0000-4000-8000-000000000011', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'three' })
    const batches: Array<{ agentUserId: string; rows: number; units: number }> = []
    const { deps, injections } = makeDeps(cloud, { onBatch: (batch) => batches.push(batch) })

    const result = await pullAgentInbox(AGENT, deps)

    expect(result).toMatchObject({ injected: 3, verdict: 'accepted' })
    expect(injections).toHaveLength(3)
    expect(batches).toEqual([{ agentUserId: AGENT, rows: 3, units: 3 }])
    for (const injection of injections) {
      expect(injection.text).toContain('<gugu_delivery route="chat"')
    }
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(2)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000006', AGENT)).toBe(1)

    // 追赶完成后再拉 = idle,零注入。
    const second = await pullAgentInbox(AGENT, deps)
    expect(second).toMatchObject({ injected: 0, verdict: 'idle' })
    expect(injections).toHaveLength(3)
  })

  it('a row no host can deliver is failed on its own: the rest is delivered without reading the failed row', async () => {
    const chat = '00000000-0000-4000-8000-000000000003'
    const cloud = new FakeCloud()
    cloud.addChat(chat, 'group')
    cloud.join(chat, AGENT, { listenMode: 'active' })
    cloud.join(chat, HUMAN)
    cloud.post({ chatId: chat, id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'before' })
    // An id that is already typed cannot be encoded into an envelope: every host refuses it, on every pull.
    cloud.post({ chatId: chat, id: 'msg:20000000-0000-4000-8000-000000000001', seq: 2, senderUserId: OTHER_AGENT, senderType: 'agent', content: 'a row with an already typed id' })
    cloud.post({ chatId: chat, id: '10000000-0000-4000-8000-000000000010', seq: 3, senderUserId: HUMAN, senderType: 'human', content: 'after' })
    const disclosed: unknown[] = []
    const { deps, injections } = makeTerminalDeps(cloud, { postDisclosure: async (row) => { disclosed.push(row) } })

    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow()
    expect(injections.map((injection) => injection.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f', '10000000-0000-4000-8000-000000000010'])
    expect(cloud.markReadCalls.map(item => item.messageId)).toEqual(injections.map(item => item.messageId))
    expect(disclosed).toEqual([expect.objectContaining({ reason: 'deliveryRejected', key: expect.stringMatching(/^delivery-rejected:/) })])
    // The unread failed source is already terminal locally: it does not fail later deliveries.
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 0 })
    expect(disclosed).toHaveLength(1)
  })

  it('a message whose comments cannot be read is failed on its own: the rest of the same read is delivered', async () => {
    const chat = '00000000-0000-4000-8000-000000000003'
    const raw = (seq: number, annotations: unknown) => ({ chat_id: chat, chat_kind: 'group', id: `10000000-0000-4000-8000-00000000000${seq}`, seq, content: `message ${seq}`, content_type: 'text',
      sender_user_id: HUMAN, sender_type: 'human', sender_display_name: 'Ada', annotations, file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {}, created_at: '2026-10-16T00:00:00Z', scan_max_ingest_seq: 3 })
    const rejected: string[] = []
    const cloud = new FakeCloud()
    cloud.addChat(chat, 'group')
    const { deps, injections } = makeTerminalDeps(cloud, { postDisclosure: async (row) => { rejected.push(row.reason) },
      fetchUnread: async () => [raw(1, null), raw(2, [{ target: null }]), raw(3, null)].map(unreadRowFromRpc) })

    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow(`message 2 of conversation ${chat} cannot be read`)
    expect(injections.map((injection) => injection.messageId)).toEqual([raw(1, null).id, raw(3, null).id])
    expect(rejected).toEqual(['deliveryRejected'])
  })

  it('a batch of only undeliverable rows injects nothing and does not claim an agent read', async () => {
    const chat = '00000000-0000-4000-8000-000000000003'
    const cloud = new FakeCloud()
    cloud.addChat(chat, 'group')
    cloud.join(chat, AGENT, { listenMode: 'active' })
    cloud.join(chat, HUMAN)
    cloud.post({ chatId: chat, id: 'msg:20000000-0000-4000-8000-000000000001', seq: 1, senderUserId: OTHER_AGENT, senderType: 'agent', content: 'notice' })
    const { deps, injections } = makeTerminalDeps(cloud)

    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow()
    expect(injections).toEqual([])
    expect(cloud.watermark(chat, AGENT)).toBe(0)
  })

  // An attachment reaches its agent as a reference: what it is and how to fetch it. The inbox moves no bytes; the agent
  // calls download_file with the file's link when it wants the file, on the machine it runs on.
  it('an attachment row is delivered as a reference: no download, no inline image, the exact call that fetches it', async () => {
    const fetched = vi.fn(async () => { throw new Error('the inbox must not fetch file bytes') })
    vi.stubGlobal('fetch', fetched)
    try {
      const cloud = new FakeCloud()
      cloud.addChat('00000000-0000-4000-8000-000000000005', 'group')
      cloud.join('00000000-0000-4000-8000-000000000005', AGENT, { listenMode: 'active' })
      cloud.join('00000000-0000-4000-8000-000000000005', HUMAN)
      cloud.post({ chatId: '00000000-0000-4000-8000-000000000005', id: '10000000-0000-4000-8000-000000000017', seq: 1, senderUserId: HUMAN, senderType: 'human', content: '10000000-0000-4000-8000-000000000017' })
      cloud.post({
        chatId: '00000000-0000-4000-8000-000000000005', id: '10000000-0000-4000-8000-000000000008', seq: 2, senderUserId: HUMAN, senderType: 'human',
        contentType: 'attachment', content: '[附件] one.png (image/png)\n[Size] 3\n[Kind] image\n[Caption]\nwhat is this', fileItemId: 'item-1',
      })
      cloud.post({ chatId: '00000000-0000-4000-8000-000000000005', id: '10000000-0000-4000-8000-000000000018', seq: 3, senderUserId: HUMAN, senderType: 'human', content: '10000000-0000-4000-8000-000000000018' })
      const batches: Array<{ agentUserId: string; rows: number; units: number }> = []
      const { deps, injections } = makeDeps(cloud, { onBatch: (batch) => batches.push(batch) })

      await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ pulled: 3, injected: 3, verdict: 'accepted' })
      expect(batches).toEqual([{ agentUserId: AGENT, rows: 3, units: 3 }])
      expect(injections.map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-000000000017', '10000000-0000-4000-8000-000000000008', '10000000-0000-4000-8000-000000000018'])
      expect(injections.every((entry) => entry.keys?.includes('text') && !entry.keys.includes('attachments'))).toBe(true)
      const image = injections[1]!.text
      expect(image).toContain('[附件] one.png (image/png)')
      expect(image).toContain('what is this')
      expect(image).toContain('[Folder file gugu-file://item-1 —')
      expect(image).toContain('[Not on this computer. To read or change it: download_file {file: "gugu-file://item-1"}]')
      expect(image).not.toContain('local path')
      expect(fetched).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // A folder file is fetched by its link (download_file's one argument), a whisper's blob (kept outside the folder) by its
  // message's link; a deleted item says there is nothing to fetch. An old URL attachment's body carries its own link.
  it('a folder file row names download_file by its link, a whisper blob by its message link; a deleted item says so; a legacy URL row has no fetch line', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000008', 'group')
    cloud.join('00000000-0000-4000-8000-000000000008', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000008', HUMAN)
    const pkg = '[附件] poll-0.1.0.guguext (application/vnd.gugu.extension+zip)\n[Size] 1200\n[Kind] file'
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000008', id: '10000000-0000-4000-8000-000000000005', seq: 1, senderUserId: HUMAN, senderType: 'human', contentType: 'attachment', content: pkg, fileItemId: 'item-7' })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000008', id: '10000000-0000-4000-8000-000000000006', seq: 2, senderUserId: HUMAN, senderType: 'human', contentType: 'attachment', content: '[附件] a.pdf (application/pdf)\n[URL] https://example.test/a.pdf\n[Size] 3\n[Kind] file' })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000008', id: '10000000-0000-4000-8000-000000000004', seq: 3, senderUserId: HUMAN, senderType: 'human', contentType: 'attachment', content: pkg, fileItemId: null })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000008', id: '10000000-0000-4000-8000-00000000000c', seq: 4, senderUserId: HUMAN, senderType: 'human', contentType: 'attachment', content: '[附件] two.png (image/png)\n[Size] 3\n[Kind] image', fileBlobId: 'blob-9' })
    const { deps, injections } = makeDeps(cloud)
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ pulled: 4 })
    const byId = new Map(injections.map((entry) => [entry.messageId, entry.text]))
    expect(byId.get('10000000-0000-4000-8000-000000000005')).toContain('[Folder file gugu-file://item-7 — show it again: message_send {file: "gugu-file://item-7"}')
    expect(byId.get('10000000-0000-4000-8000-000000000005')).toContain('[Not on this computer. To read or change it: download_file {file: "gugu-file://item-7"}]')
    for (const id of ['10000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-00000000000c']) {
      expect(byId.get(id), 'not a folder file').not.toContain('[Folder file')
    }
    expect(byId.get('10000000-0000-4000-8000-000000000006')).not.toContain('download_file')
    expect(byId.get('10000000-0000-4000-8000-00000000000c')).toContain('[Not on this computer. To read or change it: download_file {file: "gugu-chat://00000000-0000-4000-8000-000000000008/10000000-0000-4000-8000-00000000000c"}]')
    expect(byId.get('10000000-0000-4000-8000-000000000004')).toContain('[Deleted: there are no bytes to fetch]')
    expect(byId.get('10000000-0000-4000-8000-000000000004')).not.toContain('download_file')
  })

  // Only an attachment message is an attachment: a text that happens to read like an envelope gets no reference line.
  it('a text message that looks like an attachment envelope is delivered as it was written', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-00000000000a', 'group')
    cloud.join('00000000-0000-4000-8000-00000000000a', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-00000000000a', HUMAN)
    const quoted = '[附件] notes.pdf (application/pdf)\n[Size] 3\n[Kind] file'
    cloud.post({ chatId: '00000000-0000-4000-8000-00000000000a', id: '10000000-0000-4000-8000-00000000000d', seq: 1, senderUserId: HUMAN, senderType: 'human', content: quoted })
    const { deps, injections } = makeDeps(cloud)
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ pulled: 1 })
    expect(injections[0]!.text).toContain(quoted)
    expect(injections[0]!.text).not.toContain('[Deleted')
    expect(injections[0]!.text).not.toContain('download_file')
  })

  it('a agent_inbox_pull row without file_item_id / file_blob_id is refused (the database is older than this client)', () => {
    const row = { chat_id: 'c', id: '10000000-0000-4000-8000-00000000000e', seq: 1, content: 'x', created_at: '2026-10-16T00:00:00Z', client_message_id: null, named_identities: {} }
    expect(() => unreadRowFromRpc(row)).toThrow('no file_item_id / file_blob_id')
    expect(() => unreadRowFromRpc({ ...row, file_item_id: null })).toThrow('database is older than this client')
    expect(unreadRowFromRpc({ ...row, file_item_id: 'item-1', file_blob_id: null })).toMatchObject({ fileItemId: 'item-1', fileBlobId: null })
    expect(unreadRowFromRpc({ ...row, file_item_id: null, file_blob_id: 'blob-1' })).toMatchObject({ fileItemId: null, fileBlobId: 'blob-1' })
  })

  it('a agent_inbox_pull row carries its client_message_id and the named identities; without them it is refused', () => {
    const row = { chat_id: 'c', chat_kind: 'topic', id: '10000000-0000-4000-8000-00000000000e', seq: 1, content: 'x', created_at: '2026-10-16T00:00:00Z',
      file_item_id: null, file_blob_id: null }
    expect(() => unreadRowFromRpc(row)).toThrow('no client_message_id / named_identities')
    const parsed = unreadRowFromRpc({ ...row, client_message_id: 'group-rules:10000000-0000-4000-8000-00000000000e:set', named_identities: { [AGENT]: { type: 'agent', display_name: ' Claude 1 ', gugu_number: 7 } } })
    expect(parsed.clientMessageId).toBe('group-rules:10000000-0000-4000-8000-00000000000e:set')
    expect(parsed.namedIdentities?.get(AGENT)).toEqual({ guguNumber: 7, displayName: 'Claude 1', isAgent: true })
  })

  it('takes the widget identity from the actor-scoped registry projection, not from the historical body', () => {
    const row = { chat_id: 'c', id: 'original', seq: 1, content_type: 'widget',
      content: JSON.stringify({ v: 2, text: 'Counter', app: 'counter', view: 'main', wid: 'another-origin' }),
      file_item_id: null, file_blob_id: null, client_message_id: null, named_identities: {} }
    expect(unreadRowFromRpc({ ...row, widget_id: 'original' }).widgetId).toBe('original')
    expect(unreadRowFromRpc({ ...row, widget_id: null }).widgetId).toBeNull()
    expect(unreadRowFromRpc(row).widgetId).toBeNull()
  })

  it.each([false, true])('next-tool-call rows merge only for a direct transport (queue-backed=%s)', async queueBacked => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-00000000000f', 'group')
    cloud.join('00000000-0000-4000-8000-00000000000f', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-00000000000f', HUMAN)
    for (const [id, seq] of [['10000000-0000-4000-8000-00000000001b', 1], ['10000000-0000-4000-8000-00000000001c', 2], ['10000000-0000-4000-8000-00000000001d', 3]] as const) {
      cloud.post({ chatId: '00000000-0000-4000-8000-00000000000f', id, seq, senderUserId: HUMAN, senderType: 'human', content: id })
    }
    const batches: Array<{ agentUserId: string; rows: number; units: number }> = []
    const { deps, injections } = makeDeps(cloud, {
      onBatch: (batch) => batches.push(batch),
      deliveryTiming: async (): Promise<AgentInboxDeliveryTiming> => 'next-tool-call',
      claimedSources: () => new Map(), // A source ledger exists on native transports too; it is not an admission capability.
      queuesInbox: () => queueBacked,
    })

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ pulled: 3, injected: 3, verdict: 'accepted' })
    expect(batches).toEqual([{ agentUserId: AGENT, rows: 3, units: queueBacked ? 3 : 1 }])
    expect(injections).toHaveLength(queueBacked ? 3 : 1)
    if (!queueBacked) expect(injections[0]!.text).toContain('<gugu_deliveries count="3"')
    assertPerMessageAttribution(injections.map(entry => entry.text).join('\n'), ['10000000-0000-4000-8000-00000000001b', '10000000-0000-4000-8000-00000000001c', '10000000-0000-4000-8000-00000000001d'])
  })

  it('必失败对照:段级断言能判假 —— 吞掉一段/抹掉一格都必须红', () => {
    const cloud = new FakeCloud()
    void cloud
    const goodSegment = '<gugu_delivery route="chat" from_id="user:x" chat="42" msg="msg:10000000-0000-4000-8000-00000000000f" at="t"><![CDATA[hi]]></gugu_delivery>'
    expect(() => assertPerMessageAttribution(`<gugu_deliveries count="2">\n${goodSegment}\n</gugu_deliveries>`, ['10000000-0000-4000-8000-00000000000f', '10000000-0000-4000-8000-000000000010']))
      .toThrow(/expected 2 envelope segments/)
    const stripped = goodSegment.replace('from_id="user:x" ', '')
    expect(() => assertPerMessageAttribution(`<gugu_deliveries count="1">\n${stripped}\n</gugu_deliveries>`, ['10000000-0000-4000-8000-00000000000f']))
      .toThrow(/lost its from_id/)
  })
})

describe('入群门:agent 只收在场之后的消息(#5258)', () => {
  /** 一个已经聊过三条的群,agent 之后才被加进来。 */
  const groupWithHistory = (cloud: FakeCloud, chatId: string): void => {
    cloud.addChat(chatId, 'group')
    cloud.join(chatId, HUMAN)
    for (const seq of [1, 2, 3]) {
      cloud.post({ chatId, id: `20000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, seq, senderUserId: HUMAN, senderType: 'human', content: `history ${seq}` })
    }
    cloud.advanceClock('2026-08-29T12:00:00.000Z')
    cloud.join(chatId, AGENT, { listenMode: 'active' })
  }

  it('入群前的三条一条都不推,入群后的照常投递', async () => {
    const cloud = new FakeCloud()
    groupWithHistory(cloud, '00000000-0000-4000-8000-00000000000b')
    const { deps, injections } = makeDeps(cloud)

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ pulled: 0, injected: 0, verdict: 'idle' })
    expect(injections).toEqual([])

    cloud.post({ chatId: '00000000-0000-4000-8000-00000000000b', id: '10000000-0000-4000-8000-000000000014', seq: 4, senderUserId: HUMAN, senderType: 'human', content: 'so, what do you think?' })
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 1, verdict: 'accepted' })
    expect(injections.map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-000000000014'])
    expect(injections[0]!.text).not.toContain('history 1')
  })

  it('入群前的消息不被算成「已读」:游标停在 0,已读只由真投递挣来', async () => {
    const cloud = new FakeCloud()
    groupWithHistory(cloud, '00000000-0000-4000-8000-00000000000b')
    const { deps } = makeDeps(cloud)

    // 水位是人的聊天页判「agent 已读」的依据之一(deriveReadReceipt 以 水位 ≥ seq 判已读),
    // 所以它 ❌ 不能因为入群就跳到 head —— 那会让故意不投递的三条在人眼里变成 agent 已读。
    await pullAgentInbox(AGENT, deps)
    expect(cloud.watermark('00000000-0000-4000-8000-00000000000b', AGENT)).toBe(0)
    expect([...cloud.readRows]).toEqual([])

    cloud.post({ chatId: '00000000-0000-4000-8000-00000000000b', id: '10000000-0000-4000-8000-000000000014', seq: 4, senderUserId: HUMAN, senderType: 'human', content: 'four' })
    await pullAgentInbox(AGENT, deps)
    // 投递过的那一条有精确读行(人看得到「agent 读了这条」);没投递过的三条一条都没有。
    expect([...cloud.readRows]).toEqual([`10000000-0000-4000-8000-000000000014:${AGENT}`])
  })

  it('创群就在场的 agent 不受影响:开张后的每一条都收', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-00000000000a', 'group')
    cloud.join('00000000-0000-4000-8000-00000000000a', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-00000000000a', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-00000000000a', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'hello' })
    const { deps, injections } = makeDeps(cloud)
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 1 })
    expect(injections.map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f'])
  })

  it('必失败对照(变异=摘掉入群门):入群前三条全被推出去,必须红', async () => {
    const cloud = new FakeCloud()
    groupWithHistory(cloud, '00000000-0000-4000-8000-00000000000b')
    // 变异只动被测的那一格:把 agent 的入群位置挪回第一条入库之前,门就等于不存在。
    // (门按入库序判,#6327 —— 挪 joinedAt 已经挪不动它。)
    cloud.members.get(`00000000-0000-4000-8000-00000000000b:${AGENT}`)!.joinedIngestSeq = 0
    const { deps, injections } = makeDeps(cloud)
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 3 })
    expect(injections.map((entry) => entry.messageId)).toEqual(['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000003'])
  })
})

describe('P-E1 游标幂等:崩溃重启重拉,恰好一次注入', () => {
  function seed(): FakeCloud {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'once' })
    return cloud
  }

  it('拉取本身无副作用:注入前死掉的 pull 不留任何痕迹,重启后恰好一次注入、游标恰好推进一次', async () => {
    const cloud = seed()
    // 「注入前 SIGKILL」:第一次 pull 只完成了 fetch(fetch 无副作用),进程死。
    await cloud.fetchUnread({ agentUserId: AGENT })
    expect(cloud.markReadCalls).toEqual([])
    // 重启(内存清空)→ 重拉。
    resetAgentInboxReaderStateForTests()
    const { deps, injections } = makeDeps(cloud)
    await pullAgentInbox(AGENT, deps)
    await pullAgentInbox(AGENT, deps)
    expect(injections).toHaveLength(1)
    expect(cloud.markReadCalls).toHaveLength(1)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(1)
  })

  it('必失败对照(变异=游标读缓存):重拉不经真游标 ⇒ 重复注入,必须红', async () => {
    const cloud = seed()
    const cached = await cloud.fetchUnread({ agentUserId: AGENT })
    const { deps, injections } = makeDeps(cloud, {
      // 变异:fetch 无视云端游标,永远返回首次快照。
      fetchUnread: async () => structuredClone(cached),
    })
    await pullAgentInbox(AGENT, deps)
    resetAgentInboxReaderStateForTests()
    await pullAgentInbox(AGENT, deps)
    // 红:同一条稳定 id 被注入了两次 —— 这正是「重拉去重改坏」时判据要抓住的坏结果。
    expect(injections.map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f', '10000000-0000-4000-8000-00000000000f'])
  })
})

describe('P-E2 推进时机窗口(只落已裁决的 after 支)', () => {
  it('崩在注入与推进之间:消息不丢,重复以同一稳定 id 显形', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'window' })
    // 第一轮:注入受理后、游标推进前进程死(markRead 永远没跑到 —— 模拟为抛 SimulatedKill,
    // advanceCursor 收到即停,云端游标保持原位)。
    const kill = new Error('SIGKILL between inject and advance')
    const disclosures: Array<{ chatId: string; key: string; reason: string }> = []
    const { deps: crashDeps, injections: firstInjections } = makeDeps(cloud, {
      markRead: async () => { throw kill },
      postDisclosure: async (input) => { disclosures.push({ chatId: input.chatId, key: input.key, reason: input.reason }) },
    })
    await expect(pullAgentInbox(AGENT, crashDeps)).rejects.toThrow('SIGKILL between inject and advance')
    expect(firstInjections).toHaveLength(1)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(0)
    // The agent has the message: a read receipt that did not land is never said in the chat.
    expect(disclosures).toEqual([])
    // 重启 → 重拉 → 重注入:同一稳定 id 第二次出现(重是显形的),消息没有丢。
    resetAgentInboxReaderStateForTests()
    const { deps, injections } = makeDeps(cloud)
    await pullAgentInbox(AGENT, deps)
    expect(injections.map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f'])
    expect([...firstInjections, ...injections].map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f', '10000000-0000-4000-8000-00000000000f'])
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(1)
  })

  it('必失败对照(变异=推进挪到注入前):同一时序下消息静默丢失,必须红', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'lost?' })
    // 变异体:先推游标、后注入;注入点崩溃。
    const mutantAdvanceFirst = async () => {
      const rows = await cloud.fetchUnread({ agentUserId: AGENT })
      for (const row of rows) await cloud.markRead({ chatId: row.chatId, messageId: row.id, agentUserId: AGENT })
      throw new Error('SIGKILL before injection')
    }
    await expect(mutantAdvanceFirst()).rejects.toThrow('SIGKILL before injection')
    // 重启 → 重拉:游标已越过,消息再也拉不到 —— 静默丢。这个坏结果必须被读出来(红)。
    resetAgentInboxReaderStateForTests()
    const { deps, injections } = makeDeps(cloud)
    const result = await pullAgentInbox(AGENT, deps)
    expect(injections).toHaveLength(0)
    expect(result.pulled).toBe(0)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(1) // 云端声称已读,而模型从未见过 —— 丢是静默的。
  })
})

describe('P-E6 已读回执:逐条精确读行 + 顺序消费下水位前进;水位停滞由精确读行兜住', () => {
  it('拉取后逐条精确读行按 seq 序写入,水位到 max(seq)', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'a' })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000010', seq: 2, senderUserId: HUMAN, senderType: 'human', content: 'b' })
    const { deps } = makeDeps(cloud)
    await pullAgentInbox(AGENT, deps)
    expect(cloud.markReadCalls.map((call) => call.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f', '10000000-0000-4000-8000-000000000010'])
    expect(cloud.readRows.has(`10000000-0000-4000-8000-00000000000f:${AGENT}`)).toBe(true)
    expect(cloud.readRows.has(`10000000-0000-4000-8000-000000000010:${AGENT}`)).toBe(true)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(2)
  })

  it('对方的 whisper 让水位永久停滞(生产现状),精确读行仍防住重注入', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    // seq=1 是发给别人的 whisper:对本 agent 不可见,但 gap-guard 计入它。
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000020', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'psst', isWhisper: true, toUserIds: [OTHER_AGENT] })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000010', seq: 2, senderUserId: HUMAN, senderType: 'human', content: 'visible' })
    const { deps, injections } = makeDeps(cloud)
    await pullAgentInbox(AGENT, deps)
    expect(injections).toHaveLength(1)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(0) // 水位被 gap 卡住 —— 这就是「顺序消费下永不触发」不成立的读数。
    expect(cloud.readRows.has(`10000000-0000-4000-8000-000000000010:${AGENT}`)).toBe(true)
    // 若去重只靠水位,这里会重注入;精确读行必须防住。
    resetAgentInboxReaderStateForTests()
    await pullAgentInbox(AGENT, deps)
    expect(injections).toHaveLength(1)
  })
})

describe('P-E7 nudge 风暴:恰好一次注入', () => {
  function seed(): FakeCloud {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'storm' })
    return cloud
  }

  it('并发 10 连触发被 single-flight 合并,transcript 恰好一次注入、游标恰好推进一次', async () => {
    const cloud = seed()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const injections: Injection[] = []
    const { deps } = makeDeps(cloud, {
      inject: async (input) => {
        injections.push({ messageId: input.sourceMessageId, text: input.text })
        await gate
        return 'accepted'
      },
    })
    const storm = Promise.all(Array.from({ length: 10 }, () => pullAgentInbox(AGENT, deps)))
    await new Promise((resolve) => setTimeout(resolve, 10))
    release()
    const results = await storm
    // coalescing:在飞时的触发合并成至多一轮 rerun;rerun 读到已推进的游标 → 零新注入。
    expect(injections).toHaveLength(1)
    expect(cloud.markReadCalls).toHaveLength(1)
    // #6264:每个被合并的触发拿到的结果如实报出那一次真实投递,❌ 不被空手的 rerun 覆盖成 0。
    for (const result of results) {
      expect(result).toMatchObject({ pulled: 1, injected: 1, verdict: 'accepted' })
    }
  })

  it('必失败对照①(摘掉 single-flight):并发双读者双注入,必须红', async () => {
    const cloud = seed()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { deps, injections } = makeDeps(cloud, {
      inject: async (input) => {
        injections.push({ messageId: input.sourceMessageId, text: input.text })
        await gate
        return 'accepted'
      },
    })
    // 裸 pull ×2(绕过 single-flight)= 变异体。两个读者都在游标推进前读到同一批。
    const both = Promise.all([
      __pullOnceUnguardedForTests(AGENT, deps),
      __pullOnceUnguardedForTests(AGENT, deps),
    ])
    await new Promise((resolve) => setTimeout(resolve, 10))
    release()
    await both
    // 红:同一稳定 id 双注入(deps.inject 里 push 了一次,makeDeps 默认又 push 一次 —— 这里只看重复)。
    const ids = injections.map((entry) => entry.messageId)
    expect(ids.filter((id) => id === '10000000-0000-4000-8000-00000000000f').length).toBeGreaterThanOrEqual(2)
  })

  it('必失败对照②(游标推进被注释):跨触发重复注入,必须红', async () => {
    const cloud = seed()
    const { deps, injections } = makeDeps(cloud, {
      markRead: async () => { /* 变异:推进被注释掉 */ },
    })
    await pullAgentInbox(AGENT, deps)
    // 同进程内 in-memory overlay 会短暂遮住这个变异(它不持有跨崩溃真值);
    // 任何一次重启/另一个触发面就把坏结果显形 —— 这正是「游标才是真值」的证明。
    resetAgentInboxReaderStateForTests()
    await pullAgentInbox(AGENT, deps)
    expect(injections.map((entry) => entry.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f', '10000000-0000-4000-8000-00000000000f'])
  })
})

describe('三态判决与失败面', () => {
  function seed(): FakeCloud {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT, { listenMode: 'active' })
    cloud.join('00000000-0000-4000-8000-000000000003', HUMAN)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'hello' })
    return cloud
  }

  it('not-live:踢唤醒、游标不动、命中率交给下一个触发', async () => {
    const cloud = seed()
    const { deps, wakes } = makeDeps(cloud, { inject: async () => 'not-live' })
    const result = await pullAgentInbox(AGENT, deps)
    expect(result.verdict).toBe('not-live')
    expect(wakes).toEqual([AGENT])
    expect(cloud.markReadCalls).toEqual([])
  })

  it('keeps the real ACP pre-turn refusal unread, then delivers that exact message once after recovery without an error card', async () => {
    const { AcpRuntime, createAcpProcedures } = await import('@gugu/session-runtime/acp-agents')
    const { makeAcpHarness, makeStartInput } = await import('../../../../packages/session-runtime/src/acp-agents/acp-test-support')
    const h = makeAcpHarness()
    const runtime = new AcpRuntime(h.deps)
    const api = createAcpProcedures(runtime)
    const notices = vi.fn<typeof fetch>(async () => new Response('', { status: 201 }))
    vi.stubGlobal('fetch', notices)
    try {
      expect((await runtime.startSession(makeStartInput())).success).toBe(true)
      h.agent.prompt.mockRejectedValueOnce(Object.assign(new Error('Internal error'), {
        code: -32603, data: { details: 'Session not found' },
      }))
      const cloud = seed()
      const { deps, wakes } = makeDeps(cloud, { inject: async input => {
        const result = await api.promptDetached({ sessionId: 'conv-1', prompt: { text: input.text, origin: 'communication' } })
        return result.declined ? 'not-live' : {
          verdict: 'accepted', completion: api.waitPromptDetached({ requestId: result.requestId }).then(() => undefined),
        }
      } })
      expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ verdict: 'not-live', injected: 0 })
      expect(cloud.markReadCalls).toEqual([])
      expect(wakes).toEqual([AGENT])
      expect(notices).not.toHaveBeenCalled()
      expect((await runtime.startSession(makeStartInput({ providerSessionId: 'session-1' }))).success).toBe(true)
      const delivered = await pullAgentInbox(AGENT, deps)
      await delivered.completion
      expect(delivered).toMatchObject({ verdict: 'accepted', injected: 1 })
      expect(cloud.markReadCalls).toHaveLength(1)
      expect(notices).not.toHaveBeenCalled()
      expect((await pullAgentInbox(AGENT, deps)).injected).toBe(0)
      expect(h.agent.prompt).toHaveBeenCalledTimes(2)
      expect(h.agent.prompt.mock.calls[0]?.[0].prompt).toEqual(h.agent.prompt.mock.calls[1]?.[0].prompt)
    } finally {
      await runtime.dispose()
      vi.unstubAllGlobals()
    }
  })

  it.each([
    ['ECONNRESET', 'network'], ['401 Unauthorized', 'authentication'],
  ])('settles a native failure before first output once, with its cause and no re-delivery: %s', async (cause, reason) => {
    const { AcpRuntime, createAcpProcedures } = await import('@gugu/session-runtime/acp-agents')
    const { makeAcpHarness, makeStartInput } = await import('../../../../packages/session-runtime/src/acp-agents/acp-test-support')
    const h = makeAcpHarness()
    const runtime = new AcpRuntime(h.deps)
    const api = createAcpProcedures(runtime)
    const cloud = seed()
    const notices: Array<{ reason: string }> = []
    try {
      await runtime.startSession(makeStartInput())
      h.agent.prompt.mockRejectedValueOnce(new Error(cause))
      const { deps } = makeDeps(cloud, { inject: async input => {
        const result = await api.promptDetached({ sessionId: 'conv-1', prompt: { text: input.text, origin: 'communication' } })
        return result.declined ? 'not-live' : {
          verdict: 'accepted', completion: api.waitPromptDetached({ requestId: result.requestId }).then(() => undefined),
        }
      }, postDisclosure: async input => { notices.push(input) } })
      const accepted = await pullAgentInbox(AGENT, deps)
      await accepted.completion!.catch(() => {})
      expect(notices).toEqual([expect.objectContaining({ reason })])
      expect(cloud.markReadCalls).toHaveLength(1)
      expect((await pullAgentInbox(AGENT, deps)).injected).toBe(0)
      expect(h.agent.prompt).toHaveBeenCalledTimes(1)
      expect(runtime.sessionsListLiveModel().states.list.snapshot().data['conv-1'])
        .toMatchObject({ isGenerating: false, lastTurnOutcome: 'errored' })
    } finally { await runtime.dispose() }
  })

  it('describes an unaccepted retained message as pending, and a later successful admission consumes it once', async () => {
    const post = vi.fn<typeof fetch>(async () => new Response('', { status: 201 }))
    vi.stubGlobal('fetch', post)
    try {
      await postDeliveryDisclosureRow({ agentUserId: AGENT, chatId: 'chat-a', key: 'notice', threadRootId: null, reason: 'notAdmitted' }, 'test-token')
      const body = JSON.parse(post.mock.calls[0]![1]!.body as string)
      // A notice addresses no one: a reply target reads to the backend as naming its sender, and two agents' failure
      // notices then woke each other in turn. It stays in its thread.
      expect(body).not.toHaveProperty('reply_to_message_id')
      expect(body).toMatchObject({ content_type: 'system', thread_root_id: null, is_thread_root: false })
      expect(body.content).toBe('消息已保留，助理就绪后回复。')
      expect(body.content).not.toMatch(/failed|could not hand|失败/)
    } finally { vi.unstubAllGlobals() }
    const cloud = seed()
    const { deps } = makeDeps(cloud, { inject: async () => 'not-live', postDisclosure: async () => {} })
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ verdict: 'not-live' })
    expect(cloud.markReadCalls).toEqual([])
    const recovered = makeDeps(cloud)
    await pullAgentInbox(AGENT, recovered.deps)
    await pullAgentInbox(AGENT, recovered.deps)
    expect(recovered.injections.map(entry => entry.messageId)).toEqual(['10000000-0000-4000-8000-00000000000f'])
  })

  it('not-now(idle-only 忙):不唤醒、游标不动、等回合末', async () => {
    const cloud = seed()
    const { deps, wakes } = makeDeps(cloud, { inject: async () => 'not-now' })
    const result = await pullAgentInbox(AGENT, deps)
    expect(result.verdict).toBe('not-now')
    expect(wakes).toEqual([])
    expect(cloud.markReadCalls).toEqual([])
  })

  it('逐条注入失败:每条终态披露并结清(只说原因,❌ 内部编号)、灯记异常、错误上抛', async () => {
    const cloud = seed()
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000010', seq: 2, senderUserId: HUMAN, senderType: 'human', content: 'boom' })
    const disclosures: Array<{ chatId: string; key: string; reason: string }> = []
    const { deps } = makeTerminalDeps(cloud, {
      inject: async () => { throw new Error('provider exploded') },
      postDisclosure: async (input) => { disclosures.push({ chatId: input.chatId, key: input.key, reason: input.reason }) },
    })
    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow('provider exploded')
    expect(cloud.markReadCalls).toEqual([])
    expect(disclosures).toHaveLength(2)
    expect(disclosures[0]!.chatId).toBe('00000000-0000-4000-8000-000000000003')
    // #7103 owner 10-11:这一行给对话里所有人看 ⇒ 只带原因,❌ 内部编号、❌ 上游原文;没受理是咕咕这边的错。
    expect(disclosures.every(item => item.reason === 'deliveryRejected' && item.key.startsWith('delivery-rejected:'))).toBe(true)
  })

  it('失败按 agent 独立结清;同一 agent 不再重投已失败来源', async () => {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT)
    cloud.join('00000000-0000-4000-8000-000000000003', OTHER_AGENT)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000f', seq: 1, senderUserId: HUMAN, senderType: 'human', content: 'hello' })
    const keys: string[] = []
    const { deps } = makeTerminalDeps(cloud, {
      inject: async () => { throw new Error('provider failed') },
      postDisclosure: async ({ key }) => { keys.push(key) },
    })
    for (const agent of [AGENT, OTHER_AGENT]) {
      await expect(pullAgentInbox(agent, deps)).rejects.toThrow('provider failed')
    }
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ injected: 0 })
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])
  })

  // 编号 17 (10-12): the row in the chat is this failure's one notice — the error says so, and the host adds no failure bar.
  // Only when the row is there: a post that failed leaves the failure unsaid, and the bar still comes up. Each failure is its
  // own (148 评审): the same error object thrown for a second batch whose row did not land is not taken as said.
  it('批失败的那一行落下了,上抛的错误就记作「已在 chat 里说过」;落不下就不记;同一个错误对象两批各算各的', async () => {
    const failure = new Error('provider exploded')
    for (const [post, said] of [[async () => {}, true], [async () => { throw new Error('post refused') }, false]] as const) {
      resetAgentInboxReaderStateForTests()
      const cloud = seed()
      const { deps } = makeDeps(cloud, { inject: async () => { throw failure }, postDisclosure: post })
      const thrown = await pullAgentInbox(AGENT, deps).then(() => null, (error: unknown) => error)
      expect(isSaidInChat(thrown)).toBe(said)
      expect((thrown as Error).message).toBe('provider exploded')
      // Said or not, the failure carries how it was disclosed and keeps the original as its cause.
      expect((thrown as Error).cause).toBe(failure)
    }
    expect(isSaidInChat(failure)).toBe(false)
    expect(isSaidInChat(new Error('never pulled'))).toBe(false)
  })

  // Approved v6: quota/model failures use the same persisted reply as the other service failures.
  it.each([
    "Internal error: You've hit your weekly limit; private trace x123",
    'insufficient_quota',
    'API Error: 400 Model private/deepseek is not available (request id: private-trace)',
    'Selected model is at capacity. Please try a different model.',
  ])('discloses a quota or model failure in the chat without replaying its accepted source: %s', async (reason) => {
    const cloud = seed()
    let fail!: (error: Error) => void
    const completion = new Promise<void>((_, reject) => { fail = reject })
    const notices: Array<{ reason: string }> = []
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion }),
      postDisclosure: async (input) => { notices.push(input) },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    const settled = admitted.completion!.catch((error: unknown) => error)
    fail(new Error(reason))
    const thrown = await settled
    expect(notices).toHaveLength(1)
    expect(isSaidInChat(thrown)).toBe(true)
    expect((thrown as Error).message).toBe(reason)
    expect(cloud.markReadCalls).toHaveLength(1)
  })

  it.each([
    // The gateway's HTTP 400 response as carried in the accepted turn's error message.
    ['{"error":{"message":"咕咕积分不足。充值或开通会员后再发一次，或等下个周期额度刷新。","type":"invalid_request_error","param":"","code":"credits_exhausted"}}', 'creditsQuota'],
    ['HTTP 403 POST /v1/responses: Not enough quota to pre-consume for this request: 积分 0.038526 remaining, 积分 0.268432 required', 'creditsQuota'],
    ['Not enough quota to pre-consume for this request', 'creditsQuota'],
    ['积分 0.038526 remaining, 积分 0.268432 required', 'creditsQuota'],
    ['HTTP 403 Forbidden', 'authentication'],
    ['HTTP 403 Forbidden: 积分 2 remaining, 积分 1 required', 'authentication'],
    ['HTTP 403 Forbidden: 积分 1 remaining, 积分 1 required', 'authentication'],
    ["HTTP 429 rate_limit_error: You've hit your 5-hour limit · resets 5:40am", 'fiveHourQuota'],
    ["rate_limit: You’ve hit your limit · resets 8am", 'quota'],
    ['HTTP 429 {"error":{"type":"usage_limit_reached","message":"Usage limit reached"}}', 'quota'],
    ['HTTP 402 {"error":{"code":"quota_exceeded","message":"You have no quota"}}', 'quota'],
    ['HTTP 429 {"error":{"status":"RESOURCE_EXHAUSTED","details":[{"reason":"QUOTA_EXHAUSTED"}]}}', 'quota'],
    ['HTTP 429 You have exhausted your daily quota on this model.', 'quota'],
    ["HTTP 429: You've hit your weekly limit · resets Sunday", 'weeklyQuota'],
    ['HTTP 429 Quota exceeded for metric generate_content_requests per minute.', 'rateLimited'],
    ['HTTP 429 {"error":{"status":"RESOURCE_EXHAUSTED","details":[{"reason":"RATE_LIMIT_EXCEEDED"}]}}', 'rateLimited'],
    ['HTTP 429 {"error":{"status":"RESOURCE_EXHAUSTED"}}', 'rateLimited'],
    ['{"error":{"code":429}}', 'rateLimited'],
    ['code=429', 'rateLimited'],
    ['HTTP 429 per-model throttle: rateLimitType=five_hour, status=allowed_warning', 'rateLimited'],
    ['HTTP 429 account window: rateLimitType=seven_day_sonnet, status=rejected', 'weeklyQuota'],
    ['HTTP 429 Too Many Requests: exceeded token rate limit', 'rateLimited'],
  ])('discloses the classified reason for a rejected model request: %s', async (message, reason) => {
    const cloud = seed()
    const notices: Array<{ reason: string }> = []
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion: Promise.reject(new Error(message)) }),
      postDisclosure: async (input) => { notices.push(input) },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    expect(isSaidInChat(await admitted.completion!.catch((error: unknown) => error))).toBe(true)
    expect(notices).toEqual([expect.objectContaining({ reason })])
  })

  const resetSeconds = Date.parse('2026-12-03T01:50:00+08:00') / 1000
  it.each([
    ['Claude Code', { errorKind: 'rate_limit', apiErrorType: 'rate_limit_error', apiError: 'usage_limit_reached', rateLimitType: 'five_hour', status: 'rejected', resetsAt: resetSeconds }, 'fiveHourQuota'],
    ['Codex', { error: 'usage_limit_reached', resets_at: resetSeconds }, 'quota'],
    ['Gemini', { reason: 'QUOTA_EXHAUSTED', quotaResetTimeStamp: '2026-12-03T01:50:00+08:00' }, 'quota'],
  ])('keeps the %s quota reason and its reset on the persisted chat row', async (_engine, data, reason) => {
    const cloud = seed()
    const written: ReturnType<typeof deliveryDisclosureMessage>[] = []
    const message = errorDetail({ name: 'RequestError', message: 'HTTP 429 Too Many Requests', data })
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion: Promise.reject(new Error(message)) }),
      postDisclosure: async input => { written.push(deliveryDisclosureMessage(input)) },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    await admitted.completion!.catch(() => {})
    expect(written).toHaveLength(1)
    expect(parseSystemNotice(written[0]!)).toEqual({ kind: 'turn-failure', reason })
    expect(written[0]!.content).toContain('Quota resets at 2026-12-02T17:50:00.000Z')
    expect(written[0]!.content).not.toContain('HTTP 429')
  })

  it.each([
    ['HTTP 429 Retry-After: 30', 'rateLimited'],
    ['HTTP 429 apiError=usage_limit_reached, resetsAt=1796233800bad', 'quota'],
  ])('does not publish a reset time without a provider reset instant: %s', async (message, reason) => {
    const written = vi.fn()
    const { deps } = makeDeps(seed(), {
      inject: async () => ({ verdict: 'accepted', completion: Promise.reject(new Error(message)) }),
      postDisclosure: async input => { written(deliveryDisclosureMessage(input)) },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    await admitted.completion!.catch(() => {})
    const row = written.mock.calls[0]?.[0]
    expect(parseSystemNotice(row)).toEqual({ kind: 'turn-failure', reason })
    expect(row.content).not.toContain('Quota resets at')
  })

  it.each([{ named: null }, { named: [AGENT] }, { named: ['*'] }])('answers a group source\'s human author only when it addressed the agent: $named', async ({ named }) => {
    const cloud = seed()
    cloud.rows[0]!.toUserIds = named ? [...named] : null
    const notices: Array<Parameters<NonNullable<AgentInboxReaderDeps['postDisclosure']>>[0]> = []
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion: Promise.reject(new Error('HTTP 429 too many requests')) }),
      postDisclosure: async row => { notices.push(row) },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    await admitted.completion!.catch(() => {})
    expect(notices[0]!.addressed).toEqual(named ? [{ userId: HUMAN, messageIds: [cloud.rows[0]!.id] }] : [])
    expect(cloud.markReadCalls).toHaveLength(1)
    expect((await pullAgentInbox(AGENT, deps)).injected).toBe(0)
  })

  it('with the owner\'s auto-reply off, says nothing in the chat and leaves the failure to the owner', async () => {
    const cloud = seed()
    cloud.rows[0]!.toUserIds = [AGENT]
    const notices: unknown[] = []
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion: Promise.reject(new Error('HTTP 429 rate_limit_error: You\'ve hit your 5-hour limit')) }),
      postDisclosure: async row => { notices.push(row) },
      failureAutoReply: async () => false,
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    const failure = await admitted.completion!.catch((error: unknown) => error)
    expect(notices).toEqual([])
    expect(failure).toMatchObject({ disclosedInChat: false, reason: 'fiveHourQuota' })
  })

  // Owner 11-30 (「失败不就是失败, 和有没有回复有毛线关系」): a turn that failed is said as failed in its chat, though the
  // agent's message_send there had landed before the provider rejected the next request (Beta 1042's case).
  it('says a failed turn in its chat whatever the agent sent there before it failed', async () => {
    const cloud = seed()
    const notices: unknown[] = []
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion: Promise.reject(new Error('API Error: 400 Invalid request parameters.')) }),
      postDisclosure: async (input) => { notices.push(input) },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    await admitted.completion!.catch(() => {})
    expect(notices).toEqual([expect.objectContaining({ chatId: '00000000-0000-4000-8000-000000000003', reason: 'generic' })])
  })

  it('keeps a completion failure unsaid if its durable notice could not be written', async () => {
    const cloud = seed()
    let fail!: (error: Error) => void
    const completion = new Promise<void>((_, reject) => { fail = reject })
    const { deps } = makeDeps(cloud, {
      inject: async () => ({ verdict: 'accepted', completion }),
      postDisclosure: async () => { throw new Error('write refused') },
    })
    const admitted = await pullAgentInbox(AGENT, deps)
    const settled = admitted.completion!.catch((error: unknown) => error)
    fail(new Error('provider failed'))
    const error = await settled
    expect(isSaidInChat(error)).toBe(false)
    expect((error as Error).message).toBe('provider failed')
  })

  it('queued ACP admission advances once so the turn-end dequeue cannot duplicate', async () => {
    const cloud = seed()
    const machineQueue: string[] = []
    const injections: string[] = []
    const { deps } = makeDeps(cloud, {
      inject: async (input) => {
        injections.push(input.sourceMessageId!)
        machineQueue.push(input.sourceMessageId!)
        return { verdict: 'accepted', completion: Promise.resolve() }
      },
    })

    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ verdict: 'accepted', injected: 1 })
    expect(cloud.markReadCalls).toEqual([{ chatId: '00000000-0000-4000-8000-000000000003', messageId: '10000000-0000-4000-8000-00000000000f' }])
    expect(machineQueue).toEqual(['10000000-0000-4000-8000-00000000000f'])

    // The ACP machine drains its queued prompt at TurnEnded; the reader already advanced the
    // durable cloud cursor at admission, so the next trigger has nothing to pull.
    machineQueue.shift()
    await expect(pullAgentInbox(AGENT, deps)).resolves.toMatchObject({ verdict: 'idle', injected: 0 })
    expect(injections).toEqual(['10000000-0000-4000-8000-00000000000f'])
    expect(cloud.markReadCalls).toEqual([{ chatId: '00000000-0000-4000-8000-000000000003', messageId: '10000000-0000-4000-8000-00000000000f' }])
  })

  it('kick 入口记录已披露的终态失败,不反复重投坏消息', async () => {
    const cloud = seed()
    const { deps } = makeTerminalDeps(cloud, {
      inject: async () => { throw new Error('boom') },
      postDisclosure: async () => {},
    })
    kickAgentInboxPull(AGENT, deps, 'unit')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(cloud.markReadCalls).toEqual([])
    expect(deps.recordFailure).toHaveBeenCalledTimes(1)
  })

})

describe('#6036 unread scan pagination', () => {
  // 资格判断在 RPC 里(#6077):不该交给这个 agent 的行根本不回来,「一页被不相干的行占满」在 reader
  // 这一侧不再存在。这里盯的是 reader 自己的分页:一页装满就带着游标接着扫,扫描有界,失败后从未读真值重来。
  function seed(backlog: number): FakeCloud {
    const cloud = new FakeCloud()
    cloud.addChat('00000000-0000-4000-8000-000000000003', 'group')
    cloud.addChat('00000000-0000-4000-8000-000000000011', 'dm')
    cloud.join('00000000-0000-4000-8000-000000000003', AGENT)
    cloud.join('00000000-0000-4000-8000-000000000011', AGENT)
    for (let seq = 1; seq <= backlog; seq += 1) {
      cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: `30000000-0000-4000-8000-${String(seq).padStart(12, '0')}`, seq, senderUserId: HUMAN, senderType: 'human', toUserIds: [AGENT], content: `request ${seq}` })
    }
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000012', seq: backlog + 1, senderUserId: OTHER_AGENT, senderType: 'agent', toUserIds: [AGENT], content: '@target' })
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000011', id: '40000000-0000-4000-8000-000000000001', seq: 1, senderUserId: HUMAN, senderType: 'human', toUserIds: [AGENT], content: 'private request' })
    return cloud
  }
  const backlogIds = (backlog: number): string[] => Array.from({ length: backlog }, (_, index) => `30000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`)

  it.each([80, 161, 80 * 10])('drains a %i-row backlog, the later @ and a lower-seq DM, each exactly once', async (backlog) => {
    const cloud = seed(backlog)
    const { deps, injections } = makeDeps(cloud)
    const result = await pullAgentInbox(AGENT, deps)
    const expected = [...backlogIds(backlog), '10000000-0000-4000-8000-000000000012', '40000000-0000-4000-8000-000000000001']
    expect(result).toMatchObject({ pulled: backlog + 2, injected: backlog + 2 })
    expect(injections.map((row) => row.messageId)).toEqual(expected)
    expect(cloud.markReadCalls.map((row) => row.messageId)).toEqual(expected)
    expect(cloud.watermark('00000000-0000-4000-8000-000000000003', AGENT)).toBe(backlog + 1)
    await pullAgentInbox(AGENT, deps)
    expect(injections).toHaveLength(expected.length)
    resetAgentInboxReaderStateForTests()
    await pullAgentInbox(AGENT, deps)
    expect(injections).toHaveLength(expected.length)
  })

  it.each(['throw', 'not-live', 'not-now', 'read-failure'] as const)('a %s scan leaves its rows unread; the retry starts from unread truth', async (failure) => {
    const cloud = seed(0)
    cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-00000000000d', seq: 2, senderUserId: HUMAN, senderType: 'human', toUserIds: [AGENT], content: 'follow-up' })
    const first = makeDeps(cloud, {
      inject: async () => {
        if (failure === 'throw') throw new Error('provider unavailable')
        return failure === 'read-failure' ? 'accepted' : failure
      },
      markRead: async () => { throw new Error('receipt unavailable') },
      postDisclosure: async () => {},
    })
    if (failure === 'throw' || failure === 'read-failure') await expect(pullAgentInbox(AGENT, first.deps)).rejects.toThrow('unavailable')
    else expect((await pullAgentInbox(AGENT, first.deps)).verdict).toBe(failure)
    expect(cloud.readRows.size).toBe(0)
    const retry = makeDeps(cloud)
    await pullAgentInbox(AGENT, retry.deps)
    expect(retry.injections.map((row) => row.messageId)).toEqual(['10000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-00000000000d', '40000000-0000-4000-8000-000000000001'])
    expect(cloud.markReadCalls.map((row) => row.messageId)).toEqual(['10000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-00000000000d', '40000000-0000-4000-8000-000000000001'])
  })

  it('continues the page after one rejection and never retries that terminal source', async () => {
    const cloud = seed(160)
    const accepted: string[] = []
    let fail = true
    const { deps } = makeTerminalDeps(cloud, {
      inject: async ({ sourceMessageId: messageId }) => {
        if (messageId === '30000000-0000-4000-8000-000000000081' && fail) throw new Error('second page failure')
        accepted.push(messageId!)
        return 'accepted'
      },
      postDisclosure: async () => {},
    })
    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow('second page failure')
    expect(accepted).toEqual(backlogIds(160).filter(id => id !== '30000000-0000-4000-8000-000000000081'))
    fail = false
    await pullAgentInbox(AGENT, deps)
    expect(accepted).toEqual([...backlogIds(160).filter(id => id !== '30000000-0000-4000-8000-000000000081'), '10000000-0000-4000-8000-000000000012', '40000000-0000-4000-8000-000000000001'])
  })

  it('a finite scan excludes new traffic and the next trigger recovers messages behind its chat cursor', async () => {
    const cloud = seed(80)
    const requests: AgentInboxFetchInput[] = []
    let fenceAtFirstPage: number | undefined
    const { deps, injections } = makeDeps(cloud, {
      fetchUnread: async (input) => {
        requests.push(input)
        if (requests.length === 1) fenceAtFirstPage = cloud.ingest
        if (requests.length === 2) {
          cloud.advanceClock('2026-08-29T00:01:00.000Z')
          cloud.post({ chatId: '00000000-0000-4000-8000-000000000003', id: '10000000-0000-4000-8000-000000000016', seq: 82, senderUserId: HUMAN, senderType: 'human', toUserIds: [AGENT], content: 'arrived while scanning' })
          cloud.addChat('00000000-0000-4000-8000-000000000002', 'dm')
          cloud.join('00000000-0000-4000-8000-000000000002', AGENT)
          cloud.post({ chatId: '00000000-0000-4000-8000-000000000002', id: '10000000-0000-4000-8000-000000000015', seq: 1, senderUserId: HUMAN, senderType: 'human', toUserIds: [AGENT], content: 'behind cursor' })
        }
        return cloud.fetchUnread(input)
      },
    })
    await pullAgentInbox(AGENT, deps)
    expect(injections.map((row) => row.messageId)).toEqual([...backlogIds(80), '10000000-0000-4000-8000-000000000012', '40000000-0000-4000-8000-000000000001'])
    expect(requests[1]).toMatchObject({ scanAfter: { chatId: '00000000-0000-4000-8000-000000000003', seq: 80 }, scanFence: fenceAtFirstPage })
    await pullAgentInbox(AGENT, deps)
    expect(injections.map((row) => row.messageId)).toEqual([...backlogIds(80), '10000000-0000-4000-8000-000000000012', '40000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000015', '10000000-0000-4000-8000-000000000016'])
  })

})

describe('#6264 合并触发的合账', () => {
  it('前后几轮累加行数与注入数,空手的 rerun 不改写判决', () => {
    expect(combineCoalescedPulls(
      { pulled: 1, injected: 1, verdict: 'accepted' },
      { pulled: 0, injected: 0, verdict: 'idle' },
    )).toEqual({ pulled: 1, injected: 1, verdict: 'accepted' })
  })

  it('后一轮有事实时以后一轮的判决为准', () => {
    expect(combineCoalescedPulls(
      { pulled: 2, injected: 2, verdict: 'accepted' },
      { pulled: 1, injected: 0, verdict: 'not-live' },
    )).toEqual({ pulled: 3, injected: 2, verdict: 'not-live' })
  })
})

// Beta 1040: a turn-failure notice is stored under a structured key (`turn-failure:batch:<hash>`) and answers the message
// that dispatched the failed turn, so it reaches the agent that sent that message. Its reader delivers it like any row —
// one id it cannot address must not stop that agent's whole inbox — and a row it cannot prepare is disclosed, not dropped.
describe('a failure notice from another agent reaches the agent whose message it answers', () => {
  const CHAT = '00000000-0000-4000-8000-0000000000a1'
  const NOTICE = 'turn-failure:batch:6b62191fcf9bbff3312a90753053be57'
  const LATER = '10000000-0000-4000-8000-0000000000a2'

  function seed(): FakeCloud {
    const cloud = new FakeCloud()
    cloud.addChat(CHAT, 'group')
    cloud.join(CHAT, AGENT)
    cloud.join(CHAT, OTHER_AGENT)
    cloud.post({
      chatId: CHAT, id: NOTICE, seq: 1, senderUserId: OTHER_AGENT, senderType: 'agent', content: 'Delivery failed.',
      replyToMessageId: '10000000-0000-4000-8000-0000000000a0', replyToSenderUserId: AGENT,
    })
    cloud.post({ chatId: CHAT, id: LATER, seq: 2, senderUserId: HUMAN, senderType: 'human', content: 'still there?' })
    return cloud
  }

  it('delivers the notice under its own id and the message after it, and reads both', async () => {
    const cloud = seed()
    const { deps, injections } = makeDeps(cloud)
    const result = await pullAgentInbox(AGENT, deps)
    expect(result.injected).toBe(2)
    expect(injections[0]!.text).toContain(`msg="msg:${NOTICE}"`)
    expect(injections[1]!.text).toContain(`msg="msg:${LATER}"`)
    expect(cloud.markReadCalls.map((call) => call.messageId)).toEqual([NOTICE, LATER])
  })

  it('writes a new notice under a UUID derived from its key; its marker still names it and links reach it', async () => {
    const post = vi.fn<typeof fetch>(async () => new Response('', { status: 201 }))
    vi.stubGlobal('fetch', post)
    try {
      const row = { agentUserId: OTHER_AGENT, chatId: CHAT, key: NOTICE, threadRootId: null, reason: 'quota' as const }
      await postDeliveryDisclosureRow(row, 'test-token')
      await postDeliveryDisclosureRow(row, 'test-token')
      const [first, second] = post.mock.calls.map((call) => JSON.parse(call[1]!.body as string))
      expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(second.id).toBe(first.id)
      expect(parseSystemNotice({ id: first.id, content_type: 'system', sender_user_id: OTHER_AGENT, client_message_id: first.client_message_id }))
        .toEqual({ kind: 'turn-failure', reason: 'quota' })
      expect(storedMessageLink(CHAT, first.id)).toBe(`gugu-chat://${CHAT}/${first.id}`)
      // A notice stored under its key before this: still a message, reached through its conversation.
      expect(storedMessageLink(CHAT, NOTICE)).toBe(`gugu-chat://${CHAT}`)
    } finally { vi.unstubAllGlobals() }
  })
})

describe('admission of an attachment send', () => {
  const chatId = '60000000-0000-4000-8000-000000000021'
  const otherChat = '60000000-0000-4000-8000-000000000022'
  const row = (seq: number, chat = chatId): CloudRow => ({
    chatId: chat,
    id: `62000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    seq,
    senderUserId: HUMAN,
    senderType: 'human',
    content: `message ${seq}`,
  })

  function groupedCloud() {
    const cloud = new FakeCloud()
    for (const id of [chatId, otherChat]) {
      cloud.addChat(id, 'dm')
      cloud.join(id, AGENT)
    }
    const fetchUnread = async (input: AgentInboxFetchInput) =>
      (await cloud.fetchUnread(input)).map(entry => entry.chatId === chatId && entry.seq <= 2
        ? { ...entry, sendGroupId: 'the-send', sendGroupSize: 2 }
        : entry)
    return { cloud, fetchUnread }
  }

  it('holds a partial send and its later messages while unrelated chats proceed', async () => {
    const { cloud, fetchUnread } = groupedCloud()
    for (const entry of [row(1), row(3), row(4, otherChat)]) cloud.post(entry)
    const { deps, injections } = makeDeps(cloud, { fetchUnread })

    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 1, verdict: 'accepted' })
    expect(injections.map(input => input.messageId)).toEqual([row(4).id])
    expect(cloud.markReadCalls.map(call => call.messageId)).toEqual([row(4).id])

    cloud.post(row(2))
    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 3, verdict: 'accepted' })
    expect(injections.map(input => input.messageId)).toEqual([row(4).id, row(1).id, row(3).id])
    assertPerMessageAttribution(injections[1]!.text, [row(1).id, row(2).id])
    expect(cloud.markReadCalls.map(call => call.messageId)).toEqual([row(4).id, row(1).id, row(2).id, row(3).id])
  })

  it('releases a stalled send and later messages when the wait elapses', async () => {
    vi.useFakeTimers()
    try {
      const { cloud, fetchUnread } = groupedCloud()
      cloud.post(row(1))
      cloud.post(row(3))
      const { deps, injections } = makeDeps(cloud, { fetchUnread })

      expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 0, verdict: 'accepted' })
      await vi.advanceTimersByTimeAsync(59_999)
      expect(injections).toEqual([])
      await vi.advanceTimersByTimeAsync(51)
      expect(injections.map(input => input.messageId)).toEqual([row(1).id, row(3).id])
    } finally {
      resetAgentInboxReaderStateForTests()
      vi.useRealTimers()
    }
  })

  it('hands a complete send to the queue together and leaves its read receipts with the queue', async () => {
    const { cloud, fetchUnread } = groupedCloud()
    cloud.post(row(1))
    cloud.post(row(2))
    const inject = vi.fn(async (_input: AgentInboxInjectionInput) => 'enqueued' as const)
    const { deps } = makeDeps(cloud, { fetchUnread, queuesInbox: () => true, inject })

    expect(await pullAgentInbox(AGENT, deps)).toMatchObject({ injected: 2, verdict: 'enqueued' })
    expect(inject).toHaveBeenCalledOnce()
    const item = inject.mock.calls[0]![0]
    expect(item.sources?.map(({ row }) => row.id)).toEqual([row(1).id, row(2).id])
    assertPerMessageAttribution(item.text, [row(1).id, row(2).id])
    expect(cloud.markReadCalls).toEqual([])
  })
})

describe('partial batch admission', () => {
  const chatId = '60000000-0000-4000-8000-000000000031'
  const message = (seq: number): CloudRow => ({
    chatId,
    id: `62000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    seq,
    senderUserId: HUMAN,
    senderType: 'human',
    content: `message ${seq}`,
  })
  function seedBatch() {
    const cloud = new FakeCloud()
    cloud.addChat(chatId, 'dm')
    cloud.join(chatId, AGENT)
    for (const seq of [1, 2, 3]) cloud.post(message(seq))
    return cloud
  }

  it('returns the earlier completion when a later row stops admission', async () => {
    const cloud = seedBatch()
    const work = Promise.withResolvers<void>()
    const inject = vi.fn<AgentInboxReaderDeps['inject']>()
      .mockResolvedValueOnce({ verdict: 'accepted', completion: work.promise })
      .mockResolvedValueOnce('not-live')
    const { deps, wakes } = makeDeps(cloud, { inject })

    const result = await pullAgentInbox(AGENT, deps)
    expect(result).toMatchObject({ injected: 1, verdict: 'not-live' })
    expect(inject).toHaveBeenCalledTimes(2)
    expect(wakes).toEqual([AGENT])
    expect(cloud.markReadCalls.map(call => call.messageId)).toEqual([message(1).id])
    expect(result.completion).toBeInstanceOf(Promise)
    work.resolve()
    await expect(result.completion).resolves.toBeUndefined()
  })

  it('propagates a busy failure store before disclosure or further admissions', async () => {
    const cloud = seedBatch()
    const refused = new Error('provider refused the row')
    const busy = Object.assign(new Error('receipt store is busy'), { code: 'SQLITE_BUSY' })
    const inject = vi.fn<AgentInboxReaderDeps['inject']>().mockRejectedValueOnce(refused)
    const recordFailure = vi.fn<NonNullable<AgentInboxReaderDeps['recordFailure']>>().mockRejectedValueOnce(busy)
    const postDisclosure = vi.fn<NonNullable<AgentInboxReaderDeps['postDisclosure']>>()
    const { deps } = makeDeps(cloud, { inject, recordFailure, postDisclosure })

    await expect(pullAgentInbox(AGENT, deps)).rejects.toBe(busy)
    expect(inject).toHaveBeenCalledOnce()
    expect(recordFailure).toHaveBeenCalledWith(expect.objectContaining({ agentUserId: AGENT }), refused)
    expect(postDisclosure).not.toHaveBeenCalled()
    expect(cloud.markReadCalls).toEqual([])
  })

  it('continues later admissions when recording the rejected row fails without a busy error', async () => {
    const cloud = seedBatch()
    const refused = new Error('provider refused the row')
    const inject = vi.fn<AgentInboxReaderDeps['inject']>().mockResolvedValue('accepted').mockRejectedValueOnce(refused)
    const recordFailure = vi.fn<NonNullable<AgentInboxReaderDeps['recordFailure']>>().mockRejectedValueOnce(new Error('failure store unavailable'))
    const postDisclosure = vi.fn(async () => {})
    const { deps } = makeDeps(cloud, { inject, recordFailure, postDisclosure })

    await expect(pullAgentInbox(AGENT, deps)).rejects.toThrow(refused.message)
    expect(recordFailure).toHaveBeenCalledOnce()
    expect(postDisclosure).toHaveBeenCalledOnce()
    expect(inject.mock.calls.map(([item]) => item.sourceMessageId)).toEqual([1, 2, 3].map(seq => message(seq).id))
    expect(cloud.markReadCalls.map(call => call.messageId)).toEqual([message(2).id, message(3).id])
  })
})

describe('group rules on the next delivery (the session context said what the session knows)', () => {
  const room = '70000000-0000-4000-8000-000000000001'
  const msg = (seq: number) => `71000000-0000-4000-8000-${String(seq).padStart(12, '0')}`

  function rig(rules: { text: string }, overrides: Partial<AgentInboxReaderDeps> = {}) {
    const cloud = new FakeCloud()
    cloud.addChat(room, 'group')
    cloud.join(room, AGENT)
    const post = (seq: number) => cloud.post({ chatId: room, id: msg(seq), seq, senderUserId: HUMAN, senderType: 'human', content: `m${seq}` })
    const readChatFacts = vi.fn(async () => ({ kind: 'group', source_chat_id: null, group_prompt: rules.text }))
    const d = makeDeps(cloud, { readChatFacts, postDisclosure: async () => {}, ...overrides })
    const told = () => d.injections.map((entry) => {
      const match = /<group_rules( removed="true")?\/?>(?:<!\[CDATA\[([\s\S]*?)\]\]><\/group_rules>)?/.exec(entry.text)
      return match ? (match[1] ? 'removed' : match[2]) : null
    })
    return { ...d, post, readChatFacts, told }
  }

  it('a session with no context read on this host is told nothing here, and the rules are not even read', async () => {
    const d = rig({ text: 'Rule A' })
    d.post(1)
    await pullAgentInbox(AGENT, d.deps)
    expect({ told: d.told(), reads: d.readChatFacts.mock.calls.length }).toEqual({ told: [null], reads: 0 })
  })

  it('tells changed rules once, then nothing while they stay; a cleared rule is said as removed', async () => {
    const rules = { text: 'Rule A' }
    const d = rig(rules)
    recordSessionContextRules(AGENT, [[room, 'Rule A']])
    d.post(1)
    await pullAgentInbox(AGENT, d.deps)
    rules.text = 'Rule B'
    d.post(2)
    await pullAgentInbox(AGENT, d.deps)
    d.post(3)
    await pullAgentInbox(AGENT, d.deps)
    rules.text = ''
    d.post(4)
    await pullAgentInbox(AGENT, d.deps)
    expect(d.told()).toEqual([null, 'Rule B', null, 'removed'])
  })

  it('a room new to the session since its context was read is told with its first delivery, once per batch', async () => {
    const d = rig({ text: 'Rule A' })
    recordSessionContextRules(AGENT, [])
    d.post(1)
    d.post(2)
    await pullAgentInbox(AGENT, d.deps)
    expect(d.told()).toEqual(['Rule A', null])
  })

  it('a delivery the session did not take leaves the rules untold for the next one', async () => {
    let live = false
    const d = rig({ text: 'Rule A' }, { inject: async (input) => {
      if (!live) return 'not-live'
      d.injections.push({ messageId: input.sourceMessageId, text: input.text })
      return 'accepted'
    } })
    recordSessionContextRules(AGENT, [])
    d.post(1)
    await pullAgentInbox(AGENT, d.deps)
    live = true
    await pullAgentInbox(AGENT, d.deps)
    expect(d.told()).toEqual(['Rule A'])
  })
})
