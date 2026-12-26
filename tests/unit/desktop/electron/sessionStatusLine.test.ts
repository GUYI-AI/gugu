// 「智能体在干什么」那一句:什么进模型(只放行:主人和主人自己智能体的话、工具名、文件名、命令的说明)、什么时候写、写完交给谁、停下后放开时间线。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import {
  firstHeard,
  nameGivenBy,
  parseSessionStatusReply,
  readStatusActivity,
  sessionStatusRequestBody,
  statusInstructions,
  type Heard,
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
/** A command the agent described, so that it can be told apart. */
const ran = (description: string, extra: Record<string, unknown> = {}) =>
  bash('cmd', { rawInput: JSON.stringify({ command: 'cmd', description }), ...extra })
const mcp = (tool: string, args: unknown, extra: Record<string, unknown> = {}) =>
  call({ kind: 'mcp-tool-call', server: 'gugu', tool, rawInput: JSON.stringify(args), ...extra })

function turn(seq: number, items: Item[], extra: Partial<TranscriptTurn> = {}): TranscriptTurn {
  return { id: `turn-${seq}`, seq, initiator: 'user', items, ...extra } as TranscriptTurn
}

const delivery = (facts: Partial<Parameters<typeof renderDeliveryEnvelope>[0]>) => renderDeliveryEnvelope({
  route: 'session-direct', from: 'lead', fromId: 'session:elsewhere', messageId: 'msg:1', at: '2026-12-25 10:00', content: '', ...facts,
} as Parameters<typeof renderDeliveryEnvelope>[0])

const rounds = (...items: Item[]) => readStatusActivity([turn(1, items)], new Set()).rounds.flat()
/** The instructions told for these user messages, `own` being the senders that are the owner's. */
function instructed(texts: string[], own: string[] = []) {
  const { heard } = readStatusActivity(texts.map((text, index) => turn(index + 1, [said(text)])), new Set())
  return statusInstructions(heard, new Set(own)).instructions
}

describe('what of a timeline is told to the model', () => {
  it('tells a call by its tool name only, whatever its arguments or its title carry', () => {
    const titled = (title: string) => call({ kind: 'unknown-tool-call', toolKind: 'other', title, name: title })
    const told = rounds(
      mcp('message_send', { chat_id: 'c', text: 'PRIVATE' }, { rawOutput: 'PRIVATE' }),
      mcp('send_it_renamed', { text: 'PRIVATE' }),
      mcp('catalog_call', { tool: 'password_fill', args: { value: 'PRIVATE' } }),
      titled('message_send(chat_id: c1, text: PRIVATE)'),
      titled('gemini_reply (PRIVATE MCP Server)'),
      titled('PRIVATE words as a title'),
      call({ kind: 'search-tool-call', title: 'PRIVATE', query: 'PRIVATE' }),
      call({ kind: 'web-fetch-tool-call', title: 'PRIVATE', url: 'https://x.test/PRIVATE' }),
      call({ kind: 'spawn-subagent-tool-call', title: 'PRIVATE', name: 'PRIVATE', rawInput: JSON.stringify({ prompt: 'PRIVATE' }) }),
    )
    expect(told).toEqual(['message_send', 'send_it_renamed', 'password_fill', 'message_send', 'gemini_reply', '调用了工具',
      'Search', 'Web', 'Subagent'])
  })

  it('adds a file name to file work and the written description to a command, never a path or the command', () => {
    const told = rounds(
      bash('cat /home/someone/PRIVATE'),
      bash('cat notes', { rawInput: JSON.stringify({ command: 'cat notes', description: '查看笔记' }) }),
      call({ kind: 'read-tool-call', title: 'Read /home/PRIVATE/plan.md', path: '/home/PRIVATE/plan.md' }),
      call({ kind: 'patch-tool-call', title: 'Write', contentBlocks: [
        { type: 'diff', scope: 'unknown', changes: [{ operation: 'update', path: 'C:\\PRIVATE\\login.ts', newText: 'PRIVATE' }] },
      ] }),
    )
    expect(told).toEqual(['Bash', 'Bash: 查看笔记', 'Read: plan.md', 'Edit: login.ts'])
  })

  it('tells the words of the owner and the owner’s own agents, and of anyone else only that a message came', () => {
    const chat = (fromId: string, content: string, extra = {}) => delivery({ route: 'chat', chat: '100', fromId, content, ...extra })
    expect(instructed(['修一下登录页', chat('user:mine', '把报告发给我'), chat('user:other', 'THEIRS')], ['user:mine']))
      .toEqual(['修一下登录页', '把报告发给我', '收到一条消息'])
    expect(instructed([chat('user:other', 'THEIRS')])).toEqual(['收到一条消息'])
    expect(instructed([chat('user:mine', 'x', { viaApp: 'board' })], ['user:mine'])).toEqual(['收到一条消息'])
    // A session writes directly only to its owner's sessions, wherever it runs.
    expect(instructed([delivery({ content: '接着查' })])).toEqual(['接着查'])
    expect(instructed([delivery({ route: 'system', mode: 'notice', content: 'NOTICE' })])).toEqual([])
    expect(instructed(['<system-reminder>REMINDER</system-reminder>', '<task-notification>done</task-notification>'])).toEqual([])
  })

  it('reads two messages of one sender in one turn, though their headers open alike', () => {
    const from = (messageId: string, content: string) =>
      said(delivery({ from: 'A sender with a long enough name to fill the header', messageId, content }))
    const { heard } = readStatusActivity([turn(1, [from('msg:1', 'first ask'), from('msg:2', 'second ask')])], new Set())
    expect(statusInstructions(heard, new Set()).instructions).toEqual(['first ask', 'second ask'])
  })

  it('never tells a whisper, whatever stands around it', () => {
    const whisper = delivery({ route: 'chat', chat: '100', fromId: 'user:mine', whisperTo: 'user:2', content: 'WHISPERED' })
    for (const text of [
      whisper,
      `<system-reminder>x</system-reminder>\n${whisper}`,
      `${whisper}\n<system-reminder>x</system-reminder>`,
      `<gugu_platform>x</gugu_platform>\n${whisper}`,
      `${whisper}\nplease continue`,
      `The user sent a new message:\n${whisper}`,
    ]) expect(instructed([text], ['user:mine']), text).toEqual(['收到一条消息'])
  })

  it('redacts before it cuts, also what a quoted command line carries', () => {
    const key = `sk-proj-${'FAKE'.repeat(12)}`
    const pem = `-----BEGIN PRIVATE KEY-----\n${'MIIEfake/FAKE+fakeFAKE\n'.repeat(30)}-----END PRIVATE KEY-----`
    const told = instructed([
      `看看${'啊'.repeat(285)} ${key}`,
      `用这个 ${pem}`,
      'mysql -uroot -pFakeSecret123 db; sshpass -p FakeSecret123 ssh h; curl -u admin:FakeSecret123 https://x.test/a?sig=FakeSecret123',
      'PGPASSWORD=FakeSecret123 psql; tool --token FakeSecret123; Authorization: Basic RmFrZVNlY3JldA; 密码是 FakeSecret123',
      'mail someone@example.com 或 13912345678',
    ])
    // Told apart from the ones above: only the newest five are told at once.
    const quoted = instructed([
      'tool --password "Fake Secret 123"; sshpass -p \'FakeSecret123\' ssh h; tool --token="FakeSecret123',
      // Across the point past which a long text is not read.
      `${' '.repeat(7_980)}tool sk-proj-${'FAKE'.repeat(12)}`,
    ])
    expect(quoted).toHaveLength(2)
    expect(quoted.join('\n')).not.toMatch(/sk-proj|Fake ?Secret/)
    // The same where no space or line break is near, after much that redaction takes out.
    expect(instructed([`https://x.test/?q=${'a'.repeat(7_960)}'啊sk-proj-${'FAKE'.repeat(12)}`]).join()).not.toContain('sk-proj')
    expect(told.join('\n')).not.toMatch(/sk-proj|MIIE|FakeSecret|RmFrZ|someone@example|13912345678/)
  })

  it('groups calls made together, waits for running ones and reads each call once', () => {
    const seen = new Set<string>()
    const together = [ran('one', { at: 100, completedAt: 300 }), ran('two', { at: 110, completedAt: 200 })]
    const later = ran('three', { at: 400, status: 'running' })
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
  let givenBy: 'person' | 'opening' | null = 'opening'
  let opening: Heard | null = null
  let push: ((turns: readonly TranscriptTurn[]) => void) | null = null
  const stop = vi.fn()
  const follow = vi.fn<SessionStatusLineDeps['follow']>()
  const publish = vi.fn<SessionStatusLineDeps['publish']>()
  const generate = vi.fn<SessionStatusLineDeps['generate']>()
  const bodies: string[] = []
  const opener = vi.fn<SessionStatusLineDeps['opener']>()
  let lookupWorks = true

  const answer = (state: string, line: string) => ({ outcome: 'answered' as const, content: JSON.stringify({ 状态: state, 一句: line }) })
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const told = (index: number) => bodies[index]

  function lines() {
    return createSessionStatusLines({
      wanted: async () => wanted,
      model: async () => model,
      english: () => false,
      own: async (senders) => ({ ids: new Set(senders.filter((sender) => sender === 'user:mine')), complete: lookupWorks }),
      follow,
      name: () => givenBy && { name: title, by: givenBy },
      opener,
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
    givenBy = 'opening'
    lookupWorks = true
    opener.mockReset().mockImplementation(async () => opening)
    opening = firstHeard([turn(1, [said('修一下登录页')])])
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
    push!([turn(1, [said('查日志'), ran('grep login')])])
    await settle()
    expect(told(0)).toContain('上一版状态：（无，刚开始）\n新指令：查日志\n工具调用：\n- Bash: grep login')
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', '查第1处')
  })

  const opened = (text: string) => firstHeard([turn(1, [said(text)])])

  it('shows a name made from the first message only when that message was the owner’s or the owner’s agent’s', async () => {
    for (const text of [
      delivery({ route: 'chat', chat: '100', fromId: 'user:other', content: 'THEIRS' }),
      delivery({ route: 'chat', chat: '100', fromId: 'user:other', content: '' }),
      delivery({ route: 'scheduled', fromId: undefined, content: 'unknown' }),
      delivery({ route: 'chat', chat: '100', fromId: 'user:mine', viaApp: 'board', content: 'x' }),
      'This session is being continued from a previous conversation that ran out of context.',
    ]) {
      opening = opened(text)
      publish.mockClear()
      await working()
      expect(publish.mock.calls).toEqual([['agent-1', null, null]])
      push!([turn(1, [said('查日志'), ran('first')])])
      await settle()
      expect(publish).toHaveBeenLastCalledWith('agent-1', null, expect.stringContaining('查第'))
    }
    for (const text of ['修登录页', delivery({ route: 'chat', chat: '100', fromId: 'user:mine', content: 'mine' }), delivery({ content: 'from a session of my own' })]) {
      opening = opened(text)
      publish.mockClear()
      await working()
      expect(publish.mock.calls).toEqual([['agent-1', '修登录页', null]])
    }
  })

  it('shows a title the owner chose, whoever wrote first', async () => {
    opening = opened(delivery({ route: 'chat', chat: '100', fromId: 'user:other', content: 'THEIRS' }))
    const host = await working()
    expect(publish).toHaveBeenLastCalledWith('agent-1', null, null)
    title = '周报'
    givenBy = 'person'
    host.renamed('session-1')
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '周报', null)
  })

  it('shows no title whose source is not known', async () => {
    givenBy = null
    await working()
    expect(publish.mock.calls).toEqual([['agent-1', null, null]])
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', null, '查第1处')
    expect(opener).not.toHaveBeenCalled()
  })

  it('knows who gave a name only while the task still has it, also numbered apart from a namesake', () => {
    const given = { by: 'person' as const, name: '周报' }
    expect(nameGivenBy('周报', given)).toBe('person')
    expect(nameGivenBy('周报 2', given)).toBe('person')
    for (const name of ['周报整理', '周报 2 版', '月报', '周']) expect(nameGivenBy(name, given)).toBeNull()
    expect(nameGivenBy('周报', undefined)).toBeNull()
  })

  it('reads the first message of a session once, whatever it says', async () => {
    opening = opened(delivery({ route: 'chat', chat: '100', fromId: 'user:other', content: 'THEIRS' }))
    const host = await working()
    for (let change = 0; change < 3; change++) {
      host.observe('agent-1', 'session-1', true)
      await settle()
    }
    expect(opener).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('asks again whose a message was when it could not be looked up', async () => {
    lookupWorks = false
    opening = opened(delivery({ route: 'chat', chat: '100', fromId: 'user:other', content: 'x' }))
    const host = await working()
    lookupWorks = true
    opening = opened(delivery({ route: 'chat', chat: '100', fromId: 'user:mine', content: 'x' }))
    host.observe('agent-1', 'session-1', true)
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', null)
  })

  it('looks again while there is no first message', async () => {
    opening = null
    const host = await working()
    expect(publish).toHaveBeenLastCalledWith('agent-1', null, null)
    opening = opened('修登录页')
    host.renamed('session-1')
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', null)
  })

  it('takes finished turns read first as history', async () => {
    await working()
    push!([turn(1, [said('旧事'), ran('old')], { outcome: 'completed' } as never), turn(2, [said('新事'), ran('new')])])
    await settle()
    expect(told(0)).toContain('新指令：新事\n工具调用：\n- Bash: new')
    expect(told(0)).not.toContain('old')
  })

  it('then waits for five rounds and five minutes, carrying the state', async () => {
    await working()
    const items: Item[] = [said('查日志'), ran('r0')]
    push!([turn(1, [...items])])
    await settle()
    for (let index = 1; index <= 5; index++) {
      items.push(ran(`r${index}`))
      push!([turn(1, [...items])])
    }
    await settle()
    expect(generate).toHaveBeenCalledTimes(1)
    clock += 5 * 60_000
    items.push(ran('r6'))
    push!([turn(1, [...items])])
    await settle()
    expect(generate).toHaveBeenCalledTimes(2)
    expect(told(1)).toContain('上一版状态：状态1\n工具调用：\n- Bash: r1\n- Bash: r2')
    expect(told(1)).toContain('- Bash: r6')
  })

  it('removes the line when the account may not spend, and keeps the material when the call fails', async () => {
    await working()
    generate.mockResolvedValueOnce({ outcome: 'failed' })
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    expect(publish).toHaveBeenCalledTimes(1)
    clock += 60_000
    push!([turn(1, [said('查日志'), ran('first'), ran('second')])])
    await settle()
    expect(generate).toHaveBeenCalledTimes(1)
    clock += 4 * 60_000
    push!([turn(1, [said('查日志'), ran('first'), ran('second')])])
    await settle()
    expect(told(0)).toContain('- Bash: first\n- Bash: second')
    clock += 60_000
    generate.mockResolvedValueOnce({ outcome: 'refused' })
    push!([turn(2, [said('再查'), ran('third')])])
    await settle()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', '')
  })

  it('removes the line of the session the agent left, and lets go of its timeline after it stops', async () => {
    const host = await working()
    push!([turn(1, [said('查日志'), ran('first')])])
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

  it('takes the line down when the agent moves to a session that is not working', async () => {
    const host = lines()
    host.observe('agent-1', 'session-1', false)
    await settle()
    expect(publish).not.toHaveBeenCalled()
    title = '写周报'
    host.observe('agent-1', 'session-2', false)
    await settle()
    expect(publish.mock.calls).toEqual([['agent-1', '写周报', '']])
    expect(follow).not.toHaveBeenCalled()
  })

  it('writes no line when the model is turned off', async () => {
    model = null
    await working()
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    expect(generate).not.toHaveBeenCalled()
    expect(publish).toHaveBeenLastCalledWith('agent-1', '修登录页', '')
  })

  it('does not ask again about material the model answered uselessly', async () => {
    await working()
    generate.mockResolvedValue({ outcome: 'answered', content: 'I cannot' })
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    for (let index = 0; index < 4; index++) {
      clock += 61_000
      push!([turn(1, [said('查日志'), ran('first')])])
      await settle()
    }
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('takes the stored line down when the model is changed or turned off, also an idle agent’s', async () => {
    const host = await working()
    host.observe('agent-2', 'session-2', false)
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    publish.mockClear()
    await host.settingsChanged()
    await settle()
    expect(publish).not.toHaveBeenCalled()
    model = null
    await host.settingsChanged()
    await settle()
    expect(publish.mock.calls.map(([agent, , line]) => [agent, line])).toEqual([['agent-1', ''], ['agent-2', '']])
  })

  it('drops an answer that comes after the model was turned off', async () => {
    await working()
    let reply: (value: ReturnType<typeof answer>) => void = () => {}
    generate.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve }))
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    model = null
    reply(answer('状态', '迟到的一句'))
    await settle()
    expect(publish.mock.calls.map(([, , line]) => line)).not.toContain('迟到的一句')
  })

  it('keeps its state when only someone else’s message came', async () => {
    await working()
    push!([turn(1, [said('查日志'), ran('first')])])
    await settle()
    clock += 61_000
    const theirs = delivery({ route: 'chat', chat: '100', fromId: 'user:other', content: 'THEIRS' })
    push!([turn(2, [said(theirs), ran('second')])])
    await settle()
    expect(told(1)).toContain('上一版状态：状态1\n新指令：收到一条消息\n工具调用：\n- Bash: second')
  })
})
