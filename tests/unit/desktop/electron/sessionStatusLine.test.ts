// 「智能体在干什么」那一句:什么进模型(只放行:主人和主人自己智能体的话、工具名、文件名、命令的说明)、被要时才写、写完交给谁。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import {
  parseSessionStatusReply,
  readStatusActivity,
  sessionStatusRequestBody,
  statusInstructions,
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

const rounds = (...items: Item[]) => readStatusActivity([turn(1, items)]).rounds.flat()
/** The instructions told for these user messages, `own` being the senders that are the owner's. */
function instructed(texts: string[], own: string[] = []) {
  const { heard } = readStatusActivity(texts.map((text, index) => turn(index + 1, [said(text)])))
  return statusInstructions(heard, new Set(own))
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
    const { heard } = readStatusActivity([turn(1, [from('msg:1', 'first ask'), from('msg:2', 'second ask')])])
    expect(statusInstructions(heard, new Set())).toEqual(['first ask', 'second ask'])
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

  it('groups calls made together, the one still running among the newest', () => {
    const together = [ran('one', { at: 100, completedAt: 300 }), ran('two', { at: 110, completedAt: 200 })]
    const later = ran('three', { at: 400, status: 'running' })
    expect(readStatusActivity([turn(1, [...together, later])]).rounds).toEqual([['Bash: one', 'Bash: two'], ['Bash: three']])
  })

  it('tells a long stretch of work by its newest rounds', () => {
    const many = Array.from({ length: 50 }, (_, index) => ran(`r${index}`))
    const told = readStatusActivity([turn(1, many)]).rounds
    expect(told).toHaveLength(40)
    expect(told[39]).toEqual(['Bash: r49'])
  })

  it('writes the prompt with low reasoning and reads a short line back', () => {
    const body = sessionStatusRequestBody('route-model', ['low', 'high'], {
      instructions: ['查日志'], rounds: [['Bash: ls']], english: false,
    }) as { model: string; reasoning_effort: string; messages: { content: string }[] }
    expect(body).toMatchObject({ model: 'route-model', reasoning_effort: 'low' })
    expect(body.messages[1].content).toBe('指令：查日志\n工具调用：\n- Bash: ls')
    expect(parseSessionStatusReply('```json\n{"一句":"查登录日志。"}\n```')).toBe('查登录日志')
    expect(parseSessionStatusReply(`{"一句":"${'很长'.repeat(20)}"}`)).toBeNull()
    expect(parseSessionStatusReply('不知道')).toBeNull()
  })
})

describe('when a line is written', () => {
  let owner: string | null = 'owner-1'
  let model: string | null = 'gpt-6-luna'
  let agents = new Map<string, string>()
  let timelines: Record<string, TranscriptTurn[]> = {}
  let pending: string[] = []
  let ask: () => Promise<void> = async () => {}
  const stop = vi.fn(async () => {})
  const listen = vi.fn<SessionStatusLineDeps['listen']>()
  const take = vi.fn<SessionStatusLineDeps['take']>()
  const publish = vi.fn<SessionStatusLineDeps['publish']>()
  const generate = vi.fn<SessionStatusLineDeps['generate']>()
  const bodies: string[] = []

  const answer = (line: string) => ({ outcome: 'answered' as const, content: JSON.stringify({ 一句: line }) })
  const settle = () => vi.advanceTimersByTimeAsync(0)

  const lines = () => createSessionStatusLines({
    owner: async () => owner,
    agents: async (ownerId) => ownerId === 'owner-1' ? agents : new Map(),
    listen,
    take,
    model: async () => model,
    english: () => false,
    own: async (senders) => new Set(senders.filter((sender) => sender === 'user:mine')),
    turns: async (sessionId) => timelines[sessionId] ?? [],
    generate,
    publish,
  })

  /** Signed in and listening; `ask()` is then a word on the owner's topic. */
  async function listening() {
    const host = lines()
    host.follow()
    await settle()
    return host
  }

  beforeEach(() => {
    vi.useFakeTimers()
    owner = 'owner-1'
    model = 'gpt-6-luna'
    agents = new Map([['agent-1', 'session-1'], ['agent-2', 'session-2']])
    timelines = { 'session-1': [turn(1, [said('查日志'), ran('grep login')])], 'session-2': [turn(1, [said('改界面')])] }
    pending = []
    bodies.length = 0
    stop.mockClear()
    listen.mockReset().mockImplementation(async (_ownerId, asked) => { ask = asked; return stop })
    take.mockReset().mockImplementation(async (ids) => pending.filter((one) => ids.includes(one)))
    publish.mockReset().mockResolvedValue(undefined)
    generate.mockReset().mockImplementation(async (input) => {
      bodies.push((input.body('route', ['low']).messages as { content: string }[])[1].content)
      return answer(`查第${bodies.length}处`)
    })
  })
  afterEach(() => vi.useRealTimers())

  it('listens for the signed-in owner only, and writes nothing until asked', async () => {
    owner = null
    const host = await listening()
    expect(listen).not.toHaveBeenCalled()
    owner = 'owner-1'
    host.follow()
    host.follow()
    await settle()
    expect(listen.mock.calls.map(([ownerId]) => ownerId)).toEqual(['owner-1'])
    expect(generate).not.toHaveBeenCalled()
    owner = 'owner-2'
    host.follow()
    await settle()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(listen).toHaveBeenLastCalledWith('owner-2', expect.any(Function))
  })

  it('writes at most three at a time, however many are asked for and however often it is told', async () => {
    agents = new Map(Array.from({ length: 10 }, (_, i) => [`agent-${i}`, `session-${i}`]))
    timelines = Object.fromEntries([...agents.values()].map((id) => [id, [turn(1, [said('改界面')])]]))
    const open: (() => void)[] = []
    generate.mockImplementation(() => new Promise((resolve) => { open.push(() => resolve(answer('改界面'))) }))
    await listening()
    pending = [...agents.keys()].slice(0, 5)
    void ask()
    await settle()
    pending = [...agents.keys()].slice(5)
    void ask()
    await settle()
    let most = 0
    while (open.length) {
      most = Math.max(most, open.length)
      open.shift()!()
      await settle()
    }
    expect(most).toBe(3)
    expect(publish).toHaveBeenCalledTimes(10)
  })

  it('does not pay twice for what the model answered uselessly, until there is something else to ask', async () => {
    generate.mockResolvedValue({ outcome: 'answered', content: 'not the shape asked for' })
    await listening()
    pending = ['agent-1']
    await ask()
    await ask()
    expect(generate).toHaveBeenCalledTimes(1)
    timelines['session-1'] = [turn(2, [said('换个查法')])]
    await ask()
    expect(generate).toHaveBeenCalledTimes(2)
    model = 'another-model'
    await ask()
    expect(generate).toHaveBeenCalledTimes(3)
    expect(publish).not.toHaveBeenCalled()
  })

  it('subscribes again at the next change when subscribing failed', async () => {
    listen.mockRejectedValueOnce(new Error('unavailable'))
    const host = await listening()
    host.follow()
    await settle()
    expect(listen).toHaveBeenCalledTimes(2)
  })

  it('writes the lines of this computer’s agents that are asked for, from their newest turns', async () => {
    await listening()
    pending = ['agent-1', 'agent-elsewhere']
    await ask()
    expect(take).toHaveBeenLastCalledWith(['agent-1', 'agent-2'])
    expect(bodies).toEqual(['指令：查日志\n工具调用：\n- Bash: grep login'])
    expect(publish.mock.calls).toEqual([['agent-1', '查第1处']])
  })

  it('keeps the stored line when the call is refused, fails or answers uselessly', async () => {
    await listening()
    pending = ['agent-1']
    for (const outcome of [{ outcome: 'refused' as const }, { outcome: 'failed' as const }, { outcome: 'answered' as const, content: 'I cannot' }]) {
      generate.mockResolvedValueOnce(outcome)
      await ask()
    }
    expect(publish).not.toHaveBeenCalled()
  })

  it('takes the line down where no model can be asked at all', async () => {
    await listening()
    pending = ['agent-1']
    generate.mockResolvedValueOnce({ outcome: 'unavailable', own: true })
    await ask()
    expect(publish.mock.calls).toEqual([['agent-1', '']])
  })

  it('says nothing about a session with nothing in it', async () => {
    await listening()
    timelines['session-1'] = []
    pending = ['agent-1']
    await ask()
    expect(generate).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('takes the line down when asked while turned off, and all of them when it is turned off', async () => {
    const host = await listening()
    await host.settingsChanged()
    expect(publish).not.toHaveBeenCalled()
    model = null
    pending = ['agent-1']
    await ask()
    expect(generate).not.toHaveBeenCalled()
    expect(publish.mock.calls).toEqual([['agent-1', '']])
    publish.mockClear()
    await host.settingsChanged()
    expect(publish.mock.calls).toEqual([['agent-1', ''], ['agent-2', '']])
  })

  it('drops an answer that comes after the model was turned off', async () => {
    await listening()
    pending = ['agent-1']
    let reply: (value: ReturnType<typeof answer>) => void = () => {}
    generate.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve }))
    const asked = ask()
    await settle()
    model = null
    reply(answer('迟到的一句'))
    await asked
    expect(publish).not.toHaveBeenCalled()
  })
})
