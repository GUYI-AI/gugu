// 「智能体在干什么」那一句:什么进模型(工具结果、聊天原文与悄悄话进不去)、什么时候写、写完交给谁、停下后放开时间线。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import {
  parseSessionStatusReply,
  readStatusActivity,
  sessionStatusRequestBody,
} from '../../../../apps/desktop/src/session/shared/core/sessions/session-status-line'
import type { SessionStatusLineDeps } from '../../../../apps/desktop/electron/session-status-line'

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
vi.mock('../../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => log }))
const { createSessionStatusLines } = await import('../../../../apps/desktop/electron/session-status-line')

type Item = TranscriptTurn['items'][number]

let nextId = 0
const id = () => `item-${++nextId}`

function said(text: string): Item {
  return { kind: 'message', id: id(), role: 'user', text } as Item
}

function call(fields: Record<string, unknown>): Item {
  const itemId = id()
  return { id: itemId, toolCallId: itemId, title: 'Tool', status: 'done', ...fields } as unknown as Item
}

const bash = (command: string, extra: Record<string, unknown> = {}) =>
  call({ kind: 'execute-tool-call', title: command, command, rawInput: JSON.stringify({ command }), ...extra })
const mcp = (tool: string, args: unknown, extra: Record<string, unknown> = {}) =>
  call({ kind: 'mcp-tool-call', server: 'gugu', tool, rawInput: JSON.stringify(args), ...extra })

function turn(seq: number, items: Item[], extra: Partial<TranscriptTurn> = {}): TranscriptTurn {
  return { id: `turn-${seq}`, seq, initiator: 'user', items, ...extra } as TranscriptTurn
}

const delivery = (facts: Partial<Parameters<typeof renderDeliveryEnvelope>[0]>) => renderDeliveryEnvelope({
  route: 'session-direct', from: 'lead', fromId: 'session:1', messageId: 'msg:1', at: '2026-12-25 10:00', content: '', ...facts,
} as Parameters<typeof renderDeliveryEnvelope>[0])

describe('what of a timeline is told to the model', () => {
  it('tells sending and reading calls without their words', () => {
    const activity = readStatusActivity([turn(1, [
      mcp('message_send', { chat_id: 'c', text: 'SECRET BODY' }, { rawOutput: 'SENT ECHO' }),
      mcp('mcp__gugu__message_history', { chat_id: 'c' }, { outputText: 'OTHERS SAID' }),
      mcp('catalog_call', { tool: 'message_send_as_owner', args: { text: 'OWNER BODY' } }),
      mcp('catalog_call', 'unreadable'),
      call({ kind: 'unknown-tool-call', name: 'SendMessage', rawInput: JSON.stringify({ message: 'AGENT BODY' }) }),
      mcp('device_call', { name: 'mail.read', args: { id: 1 } }, { outputText: 'MAIL BODY' }),
    ])], new Set())
    expect(activity.rounds.flat()).toEqual(
      ['发了一条消息', '读了消息', '发了一条消息', 'catalog_call', '发了一条消息', '读了消息'])
    expect(JSON.stringify(activity)).not.toMatch(/SECRET|OTHERS|OWNER|AGENT BODY|ECHO|MAIL/)
  })

  it('takes the words of an instruction, but not of a whisper or a system notice', () => {
    const activity = readStatusActivity([
      turn(1, [said('修一下登录页')]),
      turn(2, [said(delivery({ content: '把报告发给我' }))]),
      turn(3, [said(delivery({ route: 'chat', chat: '100', whisperTo: 'user:2', content: 'WHISPERED' }))]),
      turn(4, [said(delivery({ route: 'system', mode: 'notice', content: 'NOTICE' }))]),
      turn(5, [said('<system-reminder>REMINDER</system-reminder>')]),
    ], new Set())
    expect(activity.instructions).toEqual(['修一下登录页', '把报告发给我', '收到一条私信'])
  })

  it('leaves credentials, addresses and phone numbers out before cutting a call short', () => {
    const activity = readStatusActivity([turn(1, [
      bash(`curl -H "Authorization: Bearer sk-${'a'.repeat(30)}" https://x.test # mail someone@example.com 13912345678`, {
        outputText: 'THE RESULT',
      }),
    ])], new Set())
    expect(activity.rounds).toHaveLength(1)
    expect(JSON.stringify(activity)).not.toMatch(/sk-aaaa|someone@example|13912345678|THE RESULT/)
  })

  it('groups calls made together, waits for running ones and reads each call once', () => {
    const seen = new Set<string>()
    const together = [bash('one', { at: 100, completedAt: 300 }), bash('two', { at: 110, completedAt: 200 })]
    const later = bash('three', { at: 400, status: 'running' })
    const first = readStatusActivity([turn(1, [...together, later])], seen)
    expect(first.rounds).toEqual([['Bash: one', 'Bash: two']])
    const done = { ...later, status: 'error', completedAt: 500 } as Item
    const second = readStatusActivity([turn(1, [...together, done])], seen)
    expect(second.rounds).toEqual([['Bash: three']])
  })

  it('writes the prompt with low reasoning and reads a short line back', () => {
    const body = sessionStatusRequestBody('route-model', ['low', 'high'], {
      state: '', instructions: ['查日志'], rounds: [['Bash: ls']], english: false,
    }) as { model: string; reasoning_effort: string; messages: { content: string }[] }
    expect(body).toMatchObject({ model: 'route-model', reasoning_effort: 'low' })
    expect(body.messages[1].content).toBe('上一版状态：（无，刚开始）\n新指令：查日志\n工具调用：\n- Bash: ls')
    expect(parseSessionStatusReply('```json\n{"状态":"在查","一句":"查登录日志。"}\n```')).toEqual({ state: '在查', line: '查登录日志' })
    expect(parseSessionStatusReply(`{"状态":"在查","一句":"${'很长'.repeat(20)}"}`)).toEqual({ state: '在查', line: null })
    expect(parseSessionStatusReply('不知道')).toBeNull()
  })
})

describe('when a line is written', () => {
  let clock = 0
  let wanted = true
  let model: string | null = 'gpt-6-luna'
  let title = '修登录页'
  let push: ((turns: readonly TranscriptTurn[]) => void) | null = null
  const stop = vi.fn()
  const follow = vi.fn<SessionStatusLineDeps['follow']>()
  const publish = vi.fn<SessionStatusLineDeps['publish']>()
  const generate = vi.fn<SessionStatusLineDeps['generate']>()
  const bodies: string[] = []

  const answer = (state: string, line: string) => ({ outcome: 'answered' as const, content: JSON.stringify({ 状态: state, 一句: line }) })
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const told = (index: number) => bodies[index]

  function lines() {
    return createSessionStatusLines({
      wanted: async () => wanted,
      model: async () => model,
      english: () => false,
      follow,
      title: () => title,
      generate,
      publish,
      now: () => clock,
    })
  }

  async function working() {
    const host = lines()
    host.observe('agent-1', 'session-1', true)
    await settle()
    return host
  }

  beforeEach(() => {
    vi.useFakeTimers()
    clock = 1_000_000
    wanted = true
    model = 'gpt-6-luna'
    title = '修登录页'
    push = null
    bodies.length = 0
    stop.mockReset()
    follow.mockReset().mockImplementation((_sessionId, read) => { push = read; return stop })
    publish.mockReset().mockResolvedValue(undefined)
    generate.mockReset().mockImplementation(async (input) => {
      bodies.push((input.body('route', ['low']).messages as { content: string }[])[1].content)
      return answer(`状态${bodies.length}`, `查第${bodies.length}处`)
    })
  })
  afterEach(() => vi.useRealTimers())

  it('follows nothing and says nothing for an account that wants no line', async () => {
    wanted = false
    await working()
    expect(follow).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('publishes the title at once and a line at the first round after an instruction', async () => {
    await working()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', null)
    push!([turn(1, [said('查日志')])])
    expect(generate).not.toHaveBeenCalled()
    push!([turn(1, [said('查日志'), bash('grep login')])])
    await settle()
    expect(told(0)).toContain('上一版状态：（无，刚开始）\n新指令：查日志\n工具调用：\n- Bash: grep login')
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', '查第1处')
  })

  it('takes finished turns read first as history', async () => {
    await working()
    push!([turn(1, [said('旧事'), bash('old')], { outcome: 'completed' } as never), turn(2, [said('新事'), bash('new')])])
    await settle()
    expect(told(0)).toContain('新指令：新事\n工具调用：\n- Bash: new')
    expect(told(0)).not.toContain('old')
  })

  it('then waits for five rounds and five minutes, carrying the state', async () => {
    await working()
    const items: Item[] = [said('查日志'), bash('r0')]
    push!([turn(1, [...items])])
    await settle()
    for (let index = 1; index <= 5; index++) {
      items.push(bash(`r${index}`))
      push!([turn(1, [...items])])
    }
    await settle()
    expect(generate).toHaveBeenCalledTimes(1)
    clock += 5 * 60_000
    items.push(bash('r6'))
    push!([turn(1, [...items])])
    await settle()
    expect(generate).toHaveBeenCalledTimes(2)
    expect(told(1)).toContain('上一版状态：状态1\n工具调用：\n- Bash: r1\n- Bash: r2')
    expect(told(1)).toContain('- Bash: r6')
  })

  it('removes the line when the account may not spend, and keeps the material when the call fails', async () => {
    await working()
    generate.mockResolvedValueOnce({ outcome: 'failed' })
    push!([turn(1, [said('查日志'), bash('first')])])
    await settle()
    expect(publish).toHaveBeenCalledTimes(1)
    clock += 60_000
    push!([turn(1, [said('查日志'), bash('first'), bash('second')])])
    await settle()
    expect(told(0)).toContain('- Bash: first\n- Bash: second')
    clock += 60_000
    generate.mockResolvedValueOnce({ outcome: 'refused' })
    push!([turn(2, [said('再查'), bash('third')])])
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', '')
  })

  it('removes the line of the session the agent left, and lets go of its timeline after it stops', async () => {
    const host = await working()
    push!([turn(1, [said('查日志'), bash('first')])])
    await settle()
    host.observe('agent-1', 'session-1', false)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(stop).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(stop).toHaveBeenCalledTimes(1)
    title = '写周报'
    host.observe('agent-1', 'session-2', true)
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '写周报', '')
    title = '写月报'
    host.renamed('session-2')
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '写月报', null)
  })

  it('writes no line when the model is turned off', async () => {
    model = null
    await working()
    push!([turn(1, [said('查日志'), bash('first')])])
    await settle()
    expect(generate).not.toHaveBeenCalled()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', '')
  })
})
