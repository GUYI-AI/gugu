import { AcpTranscriptParser, decodeSessionUpdate } from '@gugu/session-core/acp'
import { insertTurn, placeInsert, withInserts } from '@gugu/session-core/session-record/inserts'
import { createChatContext } from '@session-chat/chat-context'
import { createChatView } from '@session-chat/chat-view'
import { DEFAULT_THEME } from '@session-chat/core/theme'
import type { ChatLayoutPreset } from '@session-chat/core/layout/preset'
import type { TranscriptTurn } from '@session-chat/model'
import { createChatState } from '@session-chat/state/chat-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { until, untilStable } from '../../../../tests/support/awaitCondition'

/**
 * 新会话的第一条消息发出后立即显示。收件人和启动步骤共用一行，直到开轮才开始计时。
 * 启动失败时保留原消息并显示处理入口。
 *
 * 宿主那一侧(store 何时挂乐观行、何时留屏)见 acp-chat-store.first-prompt.test.ts;这里钉的是画出来的样子。
 */
const teardown: Array<() => void> = []

afterEach(() => {
  while (teardown.length) teardown.pop()?.()
})

function mount(preset: ChatLayoutPreset, { agentConversation }: { agentConversation?: boolean } = {}) {
  const context = createChatContext({ locale: () => 'en-US', theme: DEFAULT_THEME })
  context.setLayout({ preset, userGutter: 96, ...(agentConversation ? { agentConversation } : {}) })
  const state = createChatState(context)
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;inset:0;width:640px;height:600px'
  document.body.append(host)
  const view = createChatView({ context, state, parent: host, commands: { conversationAgentName: () => 'Ada' } })
  teardown.push(() => {
    view.dispose()
    state.dispose()
    context.dispose()
    host.remove()
  })
  return { state, host, view }
}

const FIRST = 'Look at this project.'
const header = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-slot="turn-process"]')

describe('ordinary sending stays in the transcript', () => {
  it('retains the exact bubble node and key when the runtime confirms a submitted identity', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    const clientId = 'stable-client-input'
    const sentAt = Date.now()
    state.session.setPendingPrompt({ id: clientId, text: FIRST, sentAt, delivery: { state: 'sending' } })
    await until('the submitted bubble is visible', () => !!host.querySelector('[data-user-card]'))
    const original = host.querySelector('[data-user-card]')!
    const key = original.getAttribute('data-conversation-bubble-key')
    expect(key).toBe(`conversation-bubble:${clientId}`)
    let phase = 'submitted'
    const samples: { phase: string; count: number; sameNode: boolean; key: string | null }[] = []
    let sampling = true
    const sample = () => {
      const bubbles = host.querySelectorAll('[data-user-card]')
      samples.push({ phase, count: bubbles.length, sameNode: bubbles[0] === original, key: bubbles[0]?.getAttribute('data-conversation-bubble-key') ?? null })
      if (sampling) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const turn: TranscriptTurn = { id: 'native-turn', seq: 0, initiator: 'user', startedAt: sentAt,
      items: [{ kind: 'message', role: 'user', id: clientId, seq: 0, text: FIRST, _meta: { guguClientMessageId: clientId } }] }
    phase = 'runtime'
    state.transcript.activeTurn.set(turn)
    await frame()
    // The uncorrelated native echo is withheld by the runtime; the visible entity stays unchanged.
    await frame()
    const accepted = { ...turn, items: turn.items.map(item => ({ ...item, _meta: { guguClientMessageId: clientId, guguNativeMessageId: 'native-uuid' } })) }
    phase = 'receipt'
    state.transcript.activeTurn.set(accepted)
    await frame()
    sampling = false
    expect(samples.length).toBeGreaterThanOrEqual(4)
    expect(samples).toEqual(samples.map(sample => ({ phase: sample.phase, count: 1, sameNode: true, key })))
  })

  it('draws the input once in every frame when its turn reaches history before the live turn attaches', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    const clientId = 'session:creation:0'
    const sentAt = Date.now()
    // A new session's first input is a host queue row: only its own live turn takes it over.
    state.session.setPendingPrompt({ id: clientId, text: FIRST, sentAt, held: true })
    await until('the submitted bubble and its running header are visible', () => host.querySelectorAll('[data-user-card]').length === 1 && header(host)?.getAttribute('data-live') === 'true')
    const frames: { bubbles: number; live: boolean }[] = []
    let sampling = true
    const sample = () => {
      frames.push({ bubbles: host.querySelectorAll('[data-user-card]').length, live: header(host)?.getAttribute('data-live') === 'true' })
      if (sampling) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const turn: TranscriptTurn = { id: 'session:turn:0', seq: 0, initiator: 'user', startedAt: sentAt,
      items: [{ kind: 'message', role: 'user', id: clientId, seq: 0, text: FIRST, _meta: { guguClientMessageId: clientId } }] }
    // A history read can carry the running turn before its live snapshot is attached.
    state.transcript.history.seed([turn])
    await frame()
    state.transcript.history.seed([])
    state.transcript.activeTurn.set(turn)
    await frame()
    await frame()
    sampling = false
    expect(frames.length).toBeGreaterThanOrEqual(4)
    expect(frames).toEqual(frames.map(() => ({ bubbles: 1, live: true })))
    expect(state.session.state.pendingPrompt).toBeNull()
  })

  it('keeps a first input the host handed over on screen until its own turn is drawn, through an empty history re-seed', async () => {
    // The product's order (mac1, Claude Code): the host row leaves (the store keeps it, no longer held), history is
    // re-seeded with no turn because the agent has not written one yet, and only later does the turn land.
    const { state, host } = mount('double', { agentConversation: true })
    const clientId = 'session:creation:0'
    const sentAt = Date.now()
    state.session.setPendingPrompt({ id: clientId, text: FIRST, sentAt, held: true })
    await until('the first input is drawn', () => host.querySelectorAll('[data-user-card]').length === 1)
    const frames: number[] = []
    let sampling = true
    const sample = () => {
      frames.push(host.querySelectorAll('[data-user-card]').length)
      if (sampling) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    state.session.setPendingPrompt({ id: clientId, text: FIRST, sentAt, held: false })
    state.transcript.history.seed([])
    await frame()
    await frame()
    expect(state.session.state.pendingPrompt?.id, 'an empty re-seed is not its turn').toBe(clientId)
    const turn: TranscriptTurn = { id: 'session:source:1', seq: 0, initiator: 'user', startedAt: sentAt,
      items: [{ kind: 'message', role: 'user', id: clientId, seq: 0, text: FIRST }] }
    state.transcript.history.seed([turn])
    await frame()
    await frame()
    sampling = false
    expect(state.session.state.pendingPrompt, 'its own turn takes it over').toBeNull()
    expect(frames.length).toBeGreaterThanOrEqual(4)
    expect(frames).toEqual(frames.map(() => 1))
  })

  it('a first input withdrawn before it ran leaves the screen at once', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    state.session.setPendingPrompt({ id: 'session:creation:0', text: FIRST, sentAt: Date.now(), held: true })
    await until('the first input is drawn', () => host.querySelectorAll('[data-user-card]').length === 1)
    state.session.setPendingPrompt(null)
    await until('the withdrawn input is gone', () => host.querySelectorAll('[data-user-card]').length === 0)
  })

  it('keeps the last bubble stationary when a long conversation enters host startup', async () => {
    const { state, host, view } = mount('double', { agentConversation: true })
    state.transcript.history.seed(Array.from({ length: 12 }, (_, seq) => ({
      id: `old-${seq}`, seq, initiator: 'user', startedAt: Date.now() - 30000 + seq,
      items: [{ kind: 'message', id: `old-${seq}-user`, seq: 0, role: 'user', text: `Previous input ${seq}` },
        { kind: 'message', id: `old-${seq}-reply`, seq: 1, role: 'assistant', text: `Previous reply ${seq}` }],
    } as TranscriptTurn)))
    const pending = { id: 'long-send', text: FIRST, sentAt: Date.now(), held: true, delivery: { state: 'sending' as const } }
    state.session.setPendingPrompt(pending)
    view.setScrollMode({ kind: 'tail' })
    await until('the last bubble is on screen', () => !!host.querySelector('[data-user-card="long-send"]'))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const before = host.querySelector('[data-user-card="long-send"]')!.getBoundingClientRect().top
    state.session.setPendingPrompt({ ...pending, starting: 'starting', delivery: { state: 'accepted' } })
    await until('the host startup line mounts', () => (host.textContent ?? '').includes('Sending to Ada · Starting'))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(host.querySelectorAll('[data-user-card="long-send"]')).toHaveLength(1)
    expect(Math.abs(host.querySelector('[data-user-card="long-send"]')!.getBoundingClientRect().top - before)).toBeLessThanOrEqual(1)
  })

  it.each(['single', 'double'] as ChatLayoutPreset[])('keeps one bubble through acknowledgement, history and native echo (%s)', async preset => {
    const { state, host } = mount(preset, { agentConversation: true })
    const sentAt = Date.now()
    const pending = { id: 'send', text: FIRST, sentAt, held: true, delivery: { state: 'sending' as const } }
    state.session.setPendingPrompt(pending)
    await until('the pending input is drawn', () => host.querySelectorAll('[data-user-card]').length === 1 && !!host.querySelector('[data-send-state="sending"]'))
    const top = host.querySelector('[data-user-card]')!.getBoundingClientRect().top
    state.transcript.history.seed([])
    state.session.setPendingPrompt({ ...pending, delivery: { state: 'accepted' } })
    await until('accepted input stays without its spinner', () => host.querySelectorAll('[data-user-card]').length === 1 && !host.querySelector('[data-send-state="sending"]'))
    expect(Math.abs(host.querySelector('[data-user-card]')!.getBoundingClientRect().top - top)).toBeLessThanOrEqual(1)
    state.transcript.activeTurn.set({ id: 'native', seq: 1, initiator: 'user', startedAt: sentAt, items: [] })
    await until('an early native turn does not hide the input', () => !!host.querySelector('[data-user-card="send"]'))
    state.transcript.activeTurn.set({ id: 'native', seq: 1, initiator: 'user', startedAt: sentAt,
      // The runtime stamps the input's own id on its echo (`createSubmittedPromptMessage`); its words never name it.
      items: [{ kind: 'message', id: 'echo', seq: 0, role: 'user', text: FIRST, _meta: { guguClientMessageId: 'send' } }] })
    await until('its native echo replaces the pending projection once', () => !!host.querySelector('[data-user-card="echo"]') && host.querySelectorAll('[data-user-card]').length === 1)
    expect(Math.abs(host.querySelector('[data-user-card]')!.getBoundingClientRect().top - top)).toBeLessThanOrEqual(1)
  })

  it('keeps sender-owned input waiting as sending, without a retry action or a running agent', async () => {
    const { state, host, view } = mount('double', { agentConversation: true })
    const retry = vi.fn()
    view.setCommands({ onRetrySend: retry })
    state.session.setPendingPrompt({ id: 'owned', text: FIRST, held: true,
      delivery: { state: 'waiting', reason: 'Send interrupted', error: 'SSH transport closed', retryable: false } })
    await until('automatic custody is the sending ring', () => !!host.querySelector('svg[data-send-state="waiting"]'))
    expect(host.querySelector('svg[data-send-state="waiting"] title')?.textContent).toBe('Sending: Send interrupted')
    expect(host.querySelector('[role=status], [role=alert]')).toBeNull()
    expect(host.querySelector('[data-live="true"]')).toBeNull()
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
    expect(retry).not.toHaveBeenCalled()
  })

  it('keeps the failed input and a working retry action in place', async () => {
    const { state, host, view } = mount('double', { agentConversation: true })
    const retry = vi.fn()
    view.setCommands({ onRetrySend: retry })
    state.session.setPendingPrompt({ id: 'send', text: FIRST, held: true,
      delivery: { state: 'failed', error: 'connection refused' } })
    await until('failed input exposes retry', () => !!host.querySelector('[data-send-state="failed"] button'))
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
    expect(host.querySelector('[data-send-state="failed"]')?.getAttribute('title')).toBe('connection refused')
    expect(host.querySelector('[data-live="true"]')).toBeNull()
    host.querySelector<HTMLButtonElement>('[data-send-state="failed"] button')!.click()
    expect(retry).toHaveBeenCalledWith('send')
  })
})

describe('session start with a first message', () => {
  it('a stopped turn ends with one line, 「你已停止」, and stays that way when a newer response takes over (spec agent-dm-rendering §二, #224)', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    const stopped = {
      id: 'stopped', seq: 0, initiator: 'user', startedAt: 1, endedAt: 2,
      items: [
        { kind: 'message', id: 'old-user', seq: 0, role: 'user', text: 'First request' },
        { kind: 'message', id: 'old-agent', seq: 1, role: 'assistant', text: 'Partial answer' },
      ],
      outcome: { kind: 'cancelled', reason: 'cancelled' },
    } as TranscriptTurn
    state.transcript.history.seed([stopped])
    await until('the stopped line', () => Boolean(host.querySelector('[data-slot="turn-outcome-stopped"]')))
    expect(host.querySelector('[data-slot="turn-outcome"] button'), 'a stopped turn offers no action').toBeNull()
    state.transcript.history.append([{ id: 'next', seq: 1, initiator: 'user', startedAt: 3, endedAt: 4, outcome: { kind: 'done' },
      items: [{ kind: 'message', id: 'next-user', seq: 0, role: 'user', text: 'Continue the request' }] } as TranscriptTurn])
    await until('new response appears', () => host.textContent?.includes('Continue the request') === true)
    expect(host.querySelector('[data-slot="turn-outcome-stopped"]')?.textContent).toBe('You stopped')
  })

  it.each(['single', 'double'] as ChatLayoutPreset[])(
    'shows the recipient while the first message waits for its turn ($0 layout)',
    async (preset) => {
      const { state, host } = mount(preset)
      state.session.setPendingPrompt({ id: 'first-prompt:s1', text: FIRST })

      await until('the first message and its running header are on screen', () =>
        (host.textContent?.includes(FIRST) ?? false) && header(host)?.getAttribute('data-live') === 'true'
      )
      expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
      expect(header(host)?.textContent).toContain('Sending to Ada…')
      expect(header(host)?.textContent).not.toMatch(/\d|Worked for/)
      expect(host.querySelector('[data-slot="session-condition"]')).toBeNull()
      expect(host.querySelector('[data-slot="session-start-skeleton"]')).toBeNull()

      // 会话建立、首轮开出:真的那一轮接过它,那句话只出现一次。
      const turn: TranscriptTurn = {
        id: 'live',
        seq: 0,
        initiator: 'user',
        startedAt: Date.now() - 2000,
        items: [{ kind: 'message', id: 'prompt', seq: 0, role: 'user', text: FIRST }]
      }
      state.transcript.activeTurn.set(turn)
      state.session.setPendingPrompt(null)
      await until('the real turn takes over', () => header(host)?.getAttribute('data-turn-id') ?? '', (id) => id === 'live')
      expect(header(host)?.textContent).toMatch(/Working for \d+s/)
      expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
    }
  )

  // 产品里那条会话页开着贴顶(最后一句贴到顶上、下面留出位置):乐观行与真的那一轮必须摆在同一个位置,
  // 否则会话一建立好,刚说的那句话就跳一下(真机实测:上移 20px —— 真的那一轮多出日期分隔、又贴了顶)。
  it.each(['single', 'double'] as ChatLayoutPreset[])(
    'the first message does not move when the real turn takes over ($0 layout)',
    async (preset) => {
      const { state, host } = mount(preset)
      const sentAt = Date.now()
      state.session.setPendingPrompt({ id: 'first-prompt:s1', text: FIRST, sentAt })
      await until('the optimistic first message settles', () =>
        header(host)?.getAttribute('data-live') === 'true' && Boolean(host.querySelector('[data-slot="day-separator"]'))
      )
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      // 只有一张:贴顶的就是正文里那一行自己(sticky),它得不动。
      const cards = () => [...host.querySelectorAll<HTMLElement>('[data-user-card]')].map((e) => ({ rect: e.getBoundingClientRect() }))
      const before = cards()
      expect(before).toHaveLength(1)
      expect(header(host)?.textContent).not.toMatch(/\d/)

      state.transcript.activeTurn.set({
        id: 'live',
        seq: 0,
        initiator: 'user',
        startedAt: sentAt + 300,
        items: [{ kind: 'message', id: 'prompt', seq: 0, role: 'user', text: FIRST }]
      })
      state.session.setPendingPrompt(null)
      await until('the real turn takes over', () => header(host)?.getAttribute('data-turn-id') ?? '', (id) => id === 'live')
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const after = cards()
      expect(after).toHaveLength(1)
      after.forEach((c, i) => {
        expect(Math.abs(c.rect.top - before[i]!.rect.top)).toBeLessThanOrEqual(1)
        expect(Math.abs(c.rect.left - before[i]!.rect.left)).toBeLessThanOrEqual(1)
      })
    }
  )

  it.each([false, true])('shows one untimed header on each retry until the turn opens (conversation %s)', async agentConversation => {
    const { state, host } = mount('double', { agentConversation })
    const input = { id: 'first', text: FIRST, sentAt: Date.now() - 45_000 }
    for (const failure of ['first attempt', 'second attempt']) {
      state.session.setTurnStarting('starting:engine')
      state.transcript.history.seed([insertTurn({ ...input, delivery: { state: 'receiving' } })])
      await until('the host delivery names the recipient', () => !!header(host)?.textContent?.includes('Sending to Ada · starting agent'))
      expect(header(host)?.textContent).not.toMatch(/\d+s/)
      expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
      state.transcript.history.seed([insertTurn({ ...input, delivery: { state: 'failed', failure, resendable: true } })])
      await until('the attempt fails without a work timer', () => !header(host) && !!host.querySelector('[data-send-state="failed"]'))
      state.session.setTurnStarting(null)
    }
    state.session.setTurnStarting('starting')
    state.transcript.history.seed([insertTurn({ ...input, delivery: { state: 'receiving' } })])
    await until('retry starts sending again', () => !!header(host)?.textContent?.includes('Sending to Ada · Starting'))
    state.transcript.history.seed([])
    state.transcript.activeTurn.set({ id: 'run', seq: 0, initiator: 'user', startedAt: input.sentAt, openedAt: Date.now(),
      items: [{ kind: 'message', role: 'user', id: input.id, seq: 0, text: input.text }] })
    await until('only work is timed', () => !!header(host)?.textContent?.includes(agentConversation ? '0s' : 'Working for 0s'))
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-slot="turn-process"]')).toHaveLength(1)
  })

  it('a queued first message stays untimed through startup and a history seed', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    const sentAt = Date.now() - 3000
    state.session.setPendingPrompt({ id: 'row', text: FIRST, sentAt, starting: 'starting', held: true })
    await until('the state line names the recipient', () => !!header(host)?.textContent?.includes('Sending to Ada · Starting'))
    expect(header(host)?.textContent).not.toMatch(/\d+s/)

    state.transcript.history.seed([])
    await until('a later render', () => state.session.state.pendingPrompt?.id === 'row')
    expect(state.session.state.pendingPrompt, 'a seed is not its turn').toMatchObject({ id: 'row', held: true })
    expect(host.textContent).toContain(FIRST)
  })

  it('an opened turn takes over even while the lifecycle still reports startup', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    const sentAt = Date.now()
    state.session.setTurnStarting('starting')
    state.transcript.activeTurn.set({ id: 'native', seq: 0, initiator: 'user', startedAt: sentAt,
      items: [{ kind: 'message', id: 'echo', seq: 0, role: 'user', text: FIRST }] })
    await until('the live turn is timed', () => !!host.querySelector('[data-user-card="echo"]') && /^\d+s/.test(header(host)?.textContent ?? ''))
    state.session.setTurnStarting(null)
    await until('the live turn keeps its label', () => /^\d+s/.test(header(host)?.textContent ?? ''))
  })

  it('a first message the host has taken stays through a seed that does not hold it, and leaves with the one that does', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    state.session.setPendingPrompt({ id: 'row', text: FIRST, sentAt: Date.now() - 3000, held: false })
    await until('the message on screen', () => host.textContent?.includes(FIRST) === true)

    // The record is not written yet: the timeline is read again and still holds nothing.
    state.transcript.history.seed([])
    await until('a later render', () => state.session.state.pendingPrompt?.id === 'row')
    expect(state.session.state.pendingPrompt, 'an empty seed is not its turn').toMatchObject({ id: 'row' })
    expect(host.textContent).toContain(FIRST)

    const turn = { id: 'recorded', seq: 0, initiator: 'user' as const, startedAt: Date.now(), endedAt: Date.now(),
      items: [{ kind: 'message' as const, id: 'recorded-m', seq: 0, role: 'user' as const, text: FIRST, _meta: { guguClientMessageId: 'row' } }] }
    state.transcript.history.seed([turn] as unknown as TranscriptTurn[])
    await until('the recorded turn takes the row over', () => state.session.state.pendingPrompt === null)
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
  })

  it.each([false, true])('restoring an existing session reuses its one process line (conversation: %s)', async (agentConversation) => {
    await page.viewport(800, 650)
    const { state, host } = mount('double', { agentConversation })
    const sentAt = Date.now() - 3000
    state.session.setPendingPrompt({ id: 'restoring-row', text: FIRST, sentAt, starting: 'restoring', held: true })
    await until('the message and its restoring label', () =>
      host.textContent?.includes(FIRST) === true && host.textContent.includes('Sending to Ada · Restoring')
    )
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-slot="turn-process"]')).toHaveLength(1)
    const message = host.querySelector<HTMLElement>('[data-user-card]')!.getBoundingClientRect()
    expect(message.right).toBeLessThanOrEqual(window.innerWidth)
    expect(message.bottom).toBeLessThanOrEqual(window.innerHeight)
    expect(host.textContent).not.toMatch(/Working for|Starting|Thinking/)

    state.session.setPendingPrompt({ id: 'restoring-row', text: FIRST, sentAt, held: true })
    await until('the existing line still awaits the turn', () =>
      host.textContent?.includes('Sending to Ada…') === true
    )
    expect(host.querySelectorAll('[data-slot="turn-process"]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
  })

  it('a required sign-in shows under the held first message, which no longer runs', async () => {
    const { state, host, view } = mount('double')
    // store 在启动没成时把那句话留在已提交那一档(`_holdStartupPrompt`)。
    state.transcript.history.seed([
      {
        id: 'first-prompt:s1:held',
        seq: 0,
        initiator: 'user',
        items: [{ kind: 'message', id: 'first-prompt:s1', seq: 0, role: 'user', text: FIRST }]
      }
    ])
    const signIn = vi.fn()
    view.setCommands({ onConditionAction: ({ index }) => [signIn][index]() })
    state.session.setCondition({
      code: 'auth-required',
      detail: 'sign-in-missing',
      label: 'Sign in to Claude to continue',
      actions: [{ label: 'Sign in' }]
    })
    await until('sign-in action mounts', () =>
      Boolean(host.querySelector('button[data-slot="session-condition-action"]'))
    )
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(1)
    expect(host.textContent).toContain(FIRST)
    expect(host.querySelector('[data-slot="turn-process"][data-live="true"]')).toBeNull()
    host.querySelector<HTMLButtonElement>('button[data-slot="session-condition-action"]')!.click()
    expect(signIn).toHaveBeenCalledOnce()
  })

  it('keeps the session condition row and action without exposing raw hover diagnostics', async () => {
    const { state, host, view } = mount('double');
    const retry = vi.fn();
    view.setCommands({ onConditionAction: retry });
    const label = 'Codex could not start. Update Codex, then retry.';
    state.session.setCondition({ code: 'start-failed', label, detail: 'local Codex app-server exited (code=1 signal=null)', actions: [{ label: 'Retry' }] });
    await until('condition mounts', () => Boolean(host.querySelector('[data-slot="session-condition"]')));
    const row = host.querySelector<HTMLElement>('[data-slot="session-condition"]')!;
    expect(row.textContent).toContain(label);
    expect(row.title).toBe(label);
    expect(row.outerHTML).not.toMatch(/app-server|code=1|signal=null/);
    row.querySelector<HTMLButtonElement>('button')!.click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('详情 opens in the conversation it was clicked in: the same failure elsewhere stays closed', async () => {
    const failure = { code: 'start-failed', label: 'Codex could not start.', detail: 'x', raw: 'first line\nsecond line\nthird line', actions: [{ label: 'Retry' }] } as const;
    const [one, other] = [mount('double'), mount('double')];
    const row = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-slot="session-condition"]')!;
    const details = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-slot="session-condition-details"]')!;
    const raw = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-slot="session-condition-raw"]');
    for (const { state } of [one, other]) state.session.setCondition(failure);
    await until('both rows mount', () => !!row(one.host) && !!row(other.host));

    details(one.host).click();
    await until('the raised text opens', () => !!raw(one.host));
    expect(raw(one.host)!.textContent).toContain('third line');
    expect(details(one.host).getAttribute('aria-expanded')).toBe('true');
    expect(raw(other.host)).toBeNull();
    expect(details(other.host).getAttribute('aria-expanded')).toBe('false');

    one.state.session.setCondition({ ...failure, raw: 'another failure' });
    await until('another failure starts closed', () => !raw(one.host));
    one.state.session.setCondition(failure);
    await until('the one already read is still open', () => !!raw(one.host));
    details(one.host).click();
    await until('it closes', () => !raw(one.host));
  })

  it('an action whose call is in flight is disabled: a second click does not repeat it', async () => {
    const { state, host, view } = mount('double')
    const restart = vi.fn()
    view.setCommands({ onConditionAction: restart })
    state.session.setCondition({ code: 'provider-session-missing', detail: 'missing', actions: [{ label: 'Start fresh', pending: true }] })
    await until('action mounts', () => Boolean(host.querySelector('button[data-slot="session-condition-action"]')))
    const button = host.querySelector<HTMLButtonElement>('button[data-slot="session-condition-action"]')!
    expect(button.disabled).toBe(true)
    button.click()
    expect(restart).not.toHaveBeenCalled()
  })
})

// Incoming receipts carry an envelope ID even when the provider assigns its own user-message ID.
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { PendingPrompt } from '@session-chat/state/pending-prompt'
const incomingText = (id: string, text: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Agent sender', fromType: 'agent', fromId: 'session:sender', messageId: `msg:${id}`, at: '2026-11-02 04:00 UTC-8', content: text })

describe('incoming deliveries share the transcript layout', () => {
  it.each([false, true])('keeps the envelope and position through acceptance and native echo (busy=%s)', async busy => {
    const { state, host } = mount('double', { agentConversation: true })
    const before: TranscriptTurn = { id: 'current', seq: 0, initiator: 'user', startedAt: Date.now(), items: [{ kind: 'message', id: 'current-user', seq: 0, role: 'user', text: 'Current task' }] }
    if (busy) state.transcript.activeTurn.set(before)
    const input: PendingPrompt = { id: 'delivery', text: incomingText('source-a', 'Incoming instruction'), received: true, held: true, sentAt: Date.now(), delivery: { state: 'sending' } }
    state.session.setPendingMessages([input])
    // An agent's delivery is activity from its first frame, whatever the host still holds it at.
    const row = () => host.querySelector<HTMLElement>('[data-agent-activity]')
    const once = () => {
      expect(host.querySelectorAll('[data-agent-activity]')).toHaveLength(1)
      expect(host.querySelector('[data-user-card="delivery"], [data-user-card="provider-echo"]')).toBeNull()
    }
    await until('the incoming delivery appears as activity naming its sender', () => !!row()?.textContent?.includes('Agent sender'))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const top = row()!.getBoundingClientRect().top
    once()
    state.session.setPendingMessages([{ ...input, delivery: { state: 'accepted' } }])
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    once()
    expect(row()!.getBoundingClientRect().top).toBe(top)
    const native: TranscriptTurn = { ...(busy ? before : { id: 'native', seq: 0, initiator: 'agent' as const, startedAt: input.sentAt }), items: [...(busy ? before.items : []), { kind: 'message', id: 'provider-echo', seq: 1, role: 'user', text: input.text }] }
    state.transcript.activeTurn.set(native)
    state.session.setPendingMessages([])
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await until('the native echo takes the same row', () => host.querySelectorAll('[data-agent-activity]').length === 1)
    once()
    expect(row()!.getBoundingClientRect().top).toBe(top)
  })

  it.each([
    { delivery: false, timed: true, status: 'completed' },
    { delivery: true, timed: true, status: 'failed' },
    { delivery: false, timed: false, status: 'completed' },
    { delivery: true, timed: false, status: 'failed' },
  ])('clocks a queued input after $status (delivery=$delivery, timed=$timed)', async ({ delivery, timed, status }) => {
    const { state, host } = mount('double', { agentConversation: true })
    const now = Date.now()
    const parser = new AcpTranscriptParser({ sessionId: 'held-during-compact' })
    const update = (phase: string) => decodeSessionUpdate({ sessionUpdate: 'compaction_update', compactionId: 'current', status: phase })
    parser.pushEvent(update('in_progress'), now - 169000)
    const input = { id: 'delivery', text: delivery ? incomingText('held', 'Next instruction') : 'Next instruction', ...(timed ? { sentAt: now - 52000 } : {}),
      delivery: { state: 'receiving' as const } }
    const position = placeInsert(input, parser.activeTurn!)
    const show = (accepted = false) => {
      const insert = accepted ? { ...input, delivery: { state: 'accepted' as const } } : input
      state.transcript.activeTurn.set(withInserts(parser.activeTurn!, [{ ...position, insert }], [insert]))
    }
    const step = () => host.querySelector('[data-slot="compaction-step"]')
    const live = () => host.querySelector('[data-slot="turn-process"][data-live="true"]')
    show()
    await until('the held compression is visible', () => !!step())
    if (!delivery) expect(host.querySelector('[data-user-card="delivery"]')).not.toBeNull()
    expect(step()?.textContent).toMatch(/Compacting context… 2m/)
    expect(live()).toBeNull()
    expect(host.textContent).not.toMatch(/Working for|result unknown/)

    parser.pushEvent(update(status), now)
    parser.pushEvent(update(status), now + 2000)
    expect(parser.activeTurn!.items[0]).toMatchObject({ status, completedAt: now })
    show(true)
    await until('the work clock starts after compaction', () => !!live())
    expect(live()?.textContent).toMatch(/\b[0-9]s\b/)
    expect(host.textContent).not.toContain('Compacting context')
    if (!delivery) expect(host.querySelectorAll('[data-user-card="delivery"]')).toHaveLength(1)
  })

  it('only clocks the new compaction when an agent continues the previous process', async () => {
    const { state, host } = mount('double', { agentConversation: true })
    const now = Date.now()
    const parser = new AcpTranscriptParser({ sessionId: 'compaction-continuation' })
    parser.pushEvent({ kind: 'compaction', compactionId: 'earlier', status: 'in_progress' }, now - 169000)
    parser.settleTurn({ kind: 'done' }, now - 70000)
    parser.pushEvent({ kind: 'compaction', compactionId: 'next', status: 'in_progress' }, now - 52000)
    const replay = () => {
      state.transcript.history.seed(parser.history)
      state.transcript.activeTurn.set(parser.activeTurn)
    }
    const statuses = () => [...host.querySelectorAll('[data-slot="compaction-step"]')].map(row => row.getAttribute('data-status'))
    replay()
    await until('both compactions are visible', () => statuses().length === 2)
    expect(statuses()).toEqual(['historical', 'in_progress'])
    parser.pushTail({ kind: 'compaction', compactionId: 'earlier', status: 'completed', summary: 'First result' }, now)
    replay()
    await until('the older row finishes without adding a third step', () => statuses()[0] === 'completed')
    expect(statuses()).toEqual(['completed', 'in_progress'])
  })

  it('shows a retry only for an explicit failure in the classic layout', async () => {
    const { state, host } = mount('double')
    const compact = { kind: 'compaction' as const, id: 'c', seq: 0, compactionId: 'c', startedAt: 1, summary: '' }
    const replay = (status: 'in_progress' | 'failed') => state.transcript.history.seed([
      { id: 'turn', seq: 0, initiator: 'agent', endedAt: 2, items: [{ ...compact, status }] },
    ])
    replay('in_progress')
    await until('classic boundary has no false running state', () =>
      host.querySelector('[data-slot="compaction"]')?.getAttribute('data-status') === 'historical')
    expect(host.querySelector('[data-slot="compaction-retry"]')).toBeNull()
    replay('failed')
    await until('the reported failure has a retry', () => !!host.querySelector('[data-slot="compaction-retry"]'))
  })

  it('clears delivered unknown receipts with compression and a cancelled turn, without duplicating native messages', async () => {
    const { state, host, view } = mount('double', { agentConversation: true })
    const inputs: PendingPrompt[] = ['a', 'b', 'c'].map(id => ({ id, text: incomingText(`source-${id}`, `Incoming ${id}`), received: true, delivery: { state: 'unknown', retryable: false } }))
    const history: TranscriptTurn[] = inputs.map((input, seq) => ({ id: `turn-${seq}`, seq, initiator: 'agent', items: [
      { kind: 'message', id: `echo-${seq}`, seq: 0, role: 'user', text: input.text },
      ...(seq === 1 ? [{ kind: 'compaction' as const, id: 'compression', seq: 1, compactionId: 'cmp', status: 'in_progress' as const, summary: '', startedAt: Date.now() }] : []),
    ], ...(seq === 0 ? { outcome: { kind: 'cancelled' as const, reason: 'cancelled' as const } } : {}) }))
    state.transcript.history.seed(history)
    state.session.setPendingMessages(inputs)
    state.session.setCondition({ code: 'auth-required', detail: 'sign-in-missing', label: 'Host status remains visible' })
    for (let seq = 0; seq < 3; seq++) view.revealItem(`echo-${seq}`)
    await until('all native messages replace their unknown markers', () => host.querySelectorAll('[data-user-card]').length === 3 && !host.querySelector('[data-send-state="unknown"]'))
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(3)
    expect(host.querySelectorAll('[data-send-state="unknown"] button')).toHaveLength(0)
    // turn-1 only compacts: that step is the turn, with no process header over it (option A, owner 2026-11-30), ❌ a divider.
    expect(host.querySelector('[data-slot="compaction-step"]')?.textContent).toBe('Context compaction')
    expect(host.querySelector('[data-slot="compaction"]')).toBeNull()
    expect(host.textContent).toContain('You stopped')
    expect(host.textContent).toContain('Host status remains visible')
    // Geometry is read once the rows stop moving: the markers are replaced a frame before the rows above them finish
    // measuring, and a loaded CI runner read two rows overlapping by 3.6px in that frame (#2597 run 43288653984).
    await untilStable('the rows settle', () => [...host.querySelectorAll<HTMLElement>('[data-user-card]')].map(el => el.getBoundingClientRect().top))
    const rows = [...host.querySelectorAll<HTMLElement>('[data-user-card]')].map(el => el.getBoundingClientRect()).sort((a, b) => a.top - b.top)
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.top).toBeGreaterThan(rows[i-1]!.bottom)
    state.session.setPendingMessages([])
    await until('cleared custody preserves the native rows without a status line', () => host.querySelectorAll('[data-user-card]').length === 3 && !host.querySelector('[data-send-state="unknown"]'))
    expect([...host.querySelectorAll<HTMLElement>('[data-user-card]')].map(el => el.getBoundingClientRect().top).sort((a, b) => a - b)).toEqual(rows.map(row => row.top))
    expect(host.querySelectorAll('[data-user-card]')).toHaveLength(3)
  })
})

it('shows a sending indicator alongside the existing restoring process line without moving the input', async () => {
  const { state, host } = mount('double', { agentConversation: true })
  const input: PendingPrompt = { id: 'restoring-send', text: FIRST, held: true, starting: 'restoring', delivery: { state: 'sending' } }
  state.session.setPendingPrompt(input)
  await until('restoring and sending are visible together', () => host.textContent!.includes('Sending to Ada · Restoring') && !!host.querySelector('[data-send-state="sending"]'))
  const top = host.querySelector('[data-user-card="restoring-send"]')!.getBoundingClientRect().top
  state.session.setPendingPrompt({ ...input, delivery: { state: 'accepted' } })
  await until('acknowledgement removes the spinner while recovery continues', () => !host.querySelector('[data-send-state="sending"]'))
  expect(host.textContent).toContain('Sending to Ada · Restoring')
  expect(host.querySelector('[data-user-card="restoring-send"]')!.getBoundingClientRect().top).toBe(top)
})

it('removes the tail fallback as soon as out-of-budget native history arrives, and keeps the native identity afterward', async () => {
  const { state, host, view } = mount('double', { agentConversation: true })
  const input: PendingPrompt = { id: 'budget-fallback', text: incomingText('budget-source', 'Legacy unconfirmed input'), received: true, delivery: { state: 'unknown', retryable: false } }
  const newest: TranscriptTurn = { id: 'newer', seq: 100, initiator: 'user', items: [{ kind: 'message', id: 'newer-user', seq: 0, role: 'user', text: 'Newer input' }] }
  state.transcript.history.seed([newest])
  state.session.setPendingMessages([input])
  await until('the budget fallback is in the normal transcript', () => !!host.querySelector('[data-user-card="budget-fallback"]') && !!host.querySelector('[data-send-state="unknown"]'))
  const native: TranscriptTurn = { id: 'legacy', seq: 50, initiator: 'agent', items: [{ kind: 'message', id: 'legacy-native', seq: 0, role: 'user', text: input.text }] }
  state.transcript.history.seed([native, newest])
  view.revealItem('legacy-native')
  await until('native history removes the fallback in the same handoff', () => !!host.querySelector('[data-user-card="legacy-native"]') && !host.querySelector('[data-user-card="budget-fallback"]'))
  expect(host.querySelectorAll('[data-send-state="unknown"]')).toHaveLength(0)
  state.transcript.history.prepend([{ id: 'older', seq: 10, initiator: 'user', items: [{ kind: 'message', id: 'older-user', seq: 0, role: 'user', text: 'Earlier history' }] }])
  await until('an unrelated older page has rendered', () => !!host.querySelector('[data-user-card="older-user"]'))
  expect(host.querySelectorAll('[data-user-card="legacy-native"]')).toHaveLength(1)
  expect(host.querySelector('[data-user-card="budget-fallback"]')).toBeNull()
  expect(host.querySelectorAll('[data-send-state="unknown"]')).toHaveLength(0)
  state.transcript.history.seed([newest])
  await until('a narrower history window omits the native row', () => !host.querySelector('[data-user-card="legacy-native"]'))
  expect(host.querySelector('[data-user-card="budget-fallback"]')).toBeNull()
  state.transcript.history.seed([native, newest])
  view.revealItem('legacy-native')
  await until('the same native identity returns without a false unresolved marker', () => !!host.querySelector('[data-user-card="legacy-native"]') && !host.querySelector('[data-send-state="unknown"]'))
  expect(host.querySelector('[data-user-card="budget-fallback"]')).toBeNull()
})
