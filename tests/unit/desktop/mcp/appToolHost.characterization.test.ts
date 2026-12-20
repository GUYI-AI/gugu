import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuguMcpContext } from '../../../../apps/desktop/electron/acp-engine-utils'
import { runAppAction } from '../../../../apps/desktop/electron/mcp/app-tool-host'

const chat = vi.hoisted(() => ({ approval: vi.fn(), sendCard: vi.fn(), attachment: vi.fn(), dataFile: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs', () => ({
  appApprovalChatOf: chat.approval,
  sendAppCardOf: chat.sendCard,
  appAttachmentOf: chat.attachment,
  groupDataFileOf: chat.dataFile,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/app-tool-host', () => ({
  runHumanToolAction: (_session: string, _name: string, signal: AbortSignal, perform: (signal: AbortSignal) => unknown) => perform(signal),
}))

const context: GuguMcpContext = {
  kind: 'social',
  expectedOwnerUserId: 'fixture-owner',
  subjectId: 'fixture-agent',
  agentId: 'fixture-agent',
  supabaseUrl: 'https://fixture.invalid',
  anonKey: 'fixture-anon',
  guguHome: '/fixture',
  getAccessToken: async () => 'fixture-token',
}

describe('host-side App actions', () => {
  beforeEach(() => { chat.approval.mockReset(); chat.sendCard.mockReset(); chat.attachment.mockReset(); chat.dataFile.mockReset() })

  const approval = { action: 'install', market: 'day-calendar', approval_chat_id: '123456' }
  const agent = { ...context, grantKey: 'taskpage:session-1' }
  const devices = async () => [{ device_id: 'remote' }, { device_id: 'here', label: 'Host', this_machine: true }]

  it('only an actual Ask posts, using its id and the session host, without an archive or chat grant', async () => {
    const post = vi.fn(async (_id: string, _content: string) => undefined)
    chat.approval.mockResolvedValue({ chatId: 'room', post })
    const run: NonNullable<GuguMcpContext['runAppAction']> = async (input, _signal, destination) => {
      expect(input).toEqual({ action: 'install', market: 'day-calendar' })
      expect(destination).toMatchObject({ chatId: 'room', agentUserId: context.agentId })
      destination!.post('ask-1', 'Calendar', 'Helper')
      return { installed: false, outcome: 'declined' }
    }
    await expect(runAppAction(approval, agent, run, devices)).resolves.toMatchObject({
      outcome: 'declined', public_reply: expect.stringContaining('one sentence'), approval_card: { message_id: 'ask-1', audience: 'owner_only' },
    })
    expect(post).toHaveBeenCalledExactlyOnceWith('ask-1', expect.any(String))
    expect(JSON.parse(post.mock.calls[0]![1])).toEqual({
      v: 1, type: 'app-install', text: 'Calendar', agentName: 'Helper', deviceId: 'here', machineLabel: 'Host', sessionId: 'session-1',
    })
    const quiet = { installed: true, asked: false }
    await expect(runAppAction(approval, agent, async () => quiet, devices)).resolves.toEqual(quiet)
    expect(post).toHaveBeenCalledTimes(1)
    expect(chat.sendCard).not.toHaveBeenCalled()
  })

  it('keeps a private expiry final and does not suggest a new install', async () => {
    chat.approval.mockResolvedValue({ chatId: 'room', post: async () => undefined })
    const result = await runAppAction(approval, agent, async (_input, _signal, destination) => {
      destination!.post('expired', 'Calendar', 'Helper')
      return { installed: false, outcome: 'timeout', message: 'Ask again when the person is around.' }
    }, devices)
    expect(result).toMatchObject({
      installed: false, outcome: 'timeout', message: 'The private request expired. Do not retry.',
      public_reply: expect.stringContaining('one sentence'),
    })
  })

  it.each(['chat_id', 'device', 'source_dir', 'file', 'variant', 'app', 'data'])('refuses an approval mixed with %s before dispatch', async key => {
    const run = vi.fn()
    await expect(runAppAction({ ...approval, [key]: 'other' }, agent, run, devices)).rejects.toThrow()
    expect(run).not.toHaveBeenCalled()
    expect(chat.approval).not.toHaveBeenCalled()
  })

  it.each([false, true])('reports what Open does without bumping a fork or claiming a device install (existing card: %s)', async alreadyThere => {
    const action = { action: 'pack', chat_id: 'room', source_dir: '/fixture/fork' }
    const packed = { file_path: '/fixture/a.guguext', file_name: 'github-pr-0.4.1.guguext', version: '0.4.1', local_fork: 'inbox', sha256: 'edited' }
    const run = vi.fn(async (_input: unknown) => packed)
    chat.sendCard.mockResolvedValue({ alreadyThere, differs: alreadyThere, messageId: 'card' })
    const answer = await runAppAction(action, context, run, undefined) as { next: string }
    expect(run).toHaveBeenCalledOnce()
    expect(chat.sendCard).toHaveBeenCalledOnce()
    expect(answer.next).toMatch(/Open.*installed.*fork/i)
    expect(answer.next).not.toContain('already put it')
    if (alreadyThere) expect(answer.next).toContain('nothing new was sent')
  })

  it('preserves the same-version warning when installing and sharing a fork', async () => {
    const action = { action: 'install', chat_id: 'room', source_dir: '/fixture/fork' }
    const run = vi.fn(async (input: unknown) => (input as { action: string }).action === 'install'
      ? { installed: true, id: 'github-pr', next: 'Installed here.' }
      : { file_path: '/fixture/a.guguext', file_name: 'github-pr-0.4.1.guguext', local_fork: 'inbox', sha256: 'edited' })
    chat.sendCard.mockResolvedValue({ alreadyThere: false, differs: false, messageId: 'card' })
    const answer = await runAppAction(action, context, run, undefined) as { next: string }
    expect(answer.next).toContain('Installed here.')
    expect(answer.next).toMatch(/Open.*installed.*fork/i)
  })

  it('bumps and repacks once when the chat already has different bytes for this version', async () => {
    const action = { action: 'pack', chat_id: 'storage-chat', source_dir: '/fixture/example' }
    const original = { file_path: '/fixture/app-1.guguext', file_name: 'app-1.guguext', sha256: 'old' }
    const bumped = { file_path: '/fixture/app-2.guguext', file_name: 'app-2.guguext', sha256: 'new' }
    const run = vi.fn<(input: unknown) => Promise<unknown>>()
      .mockResolvedValueOnce(original).mockResolvedValueOnce({ version: '1.0.1' }).mockResolvedValueOnce(bumped)
    chat.sendCard
      .mockResolvedValueOnce({ alreadyThere: true, differs: true, messageId: 'old-card' })
      .mockResolvedValueOnce({ alreadyThere: false, differs: false, messageId: 'new-card' })

    expect(await runAppAction(action, context, run, undefined))
      .toMatchObject({ ...bumped, message_id: 'new-card', next: expect.stringContaining('1.0.1') })
    expect(run.mock.calls).toEqual([[action, undefined], [{ action: 'bump', source_dir: action.source_dir }, undefined], [action, undefined]])
    expect(chat.sendCard.mock.calls).toEqual([
      [context, { chatId: action.chat_id, filePath: original.file_path, fileName: original.file_name, sha256: original.sha256 }],
      [context, { chatId: action.chat_id, filePath: bumped.file_path, fileName: bumped.file_name, sha256: bumped.sha256 }],
    ])
  })

  it('installs a chat\'s .guguext by its file link, as the message that sent it', async () => {
    const file = 'gugu-file://00000000-0000-4000-8000-000000000002'
    chat.attachment.mockResolvedValue({ message_id: 'card-message', reader: context.agentId })
    const run = vi.fn(async (_action: unknown) => ({ installed: true }))
    expect(await runAppAction({ action: 'install', file }, context, run, undefined)).toEqual({ installed: true })
    expect(chat.attachment).toHaveBeenCalledExactlyOnceWith(context, file)
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'install_attachment', message_id: 'card-message', reader: context.agentId }, undefined)
  })

  it('does not pack or share when installation was declined', async () => {
    const action = { action: 'install', chat_id: 'storage-chat', source_dir: '/fixture/app' }
    const declined = { installed: false, outcome: 'declined' }
    const run = vi.fn(async (_action: unknown) => declined)
    expect(await runAppAction(action, context, run, undefined)).toBe(declined)
    expect(run).toHaveBeenCalledExactlyOnceWith(action, undefined)
    expect(chat.sendCard).not.toHaveBeenCalled()
  })

  it('puts a market App\'s card in the chat before the install waits on the person', async () => {
    const action = { action: 'install', chat_id: 'storage-chat', market: 'reader' }
    const packed = { file_path: '/fixture/reader-1.2.0.guguext', file_name: 'reader-1.2.0.guguext', sha256: 'market' }
    const order: string[] = []
    const run = vi.fn(async (input: unknown) => {
      order.push((input as { action: string }).action)
      return (input as { action: string }).action === 'pack_market' ? packed : { installed: false, outcome: 'timeout', id: 'reader', message: 'Nobody answered' }
    })
    chat.sendCard.mockImplementation(async () => { order.push('card'); return { alreadyThere: false, differs: false, messageId: 'request-card' } })

    expect(await runAppAction(action, context, run, undefined)).toMatchObject({
      installed: false, outcome: 'timeout', message: 'Nobody answered', message_id: 'request-card', next: expect.stringContaining('still install it from the card'),
    })
    expect(order).toEqual(['pack_market', 'card', 'install'])
    expect(run.mock.calls).toEqual([[{ action: 'pack_market', market: 'reader' }, undefined], [action, undefined]])
    expect(chat.sendCard).toHaveBeenCalledExactlyOnceWith(context, { chatId: 'storage-chat', filePath: packed.file_path, fileName: packed.file_name, sha256: packed.sha256 })
  })

  it('sends a market App\'s card once when the person installs it', async () => {
    const action = { action: 'install', chat_id: 'storage-chat', market: 'reader' }
    const packed = { file_path: '/fixture/reader-1.2.0.guguext', file_name: 'reader-1.2.0.guguext', sha256: 'market' }
    const run = vi.fn(async (input: unknown) =>
      (input as { action: string }).action === 'pack_market' ? packed : { installed: true, id: 'reader', next: 'Installed.' })
    chat.sendCard.mockResolvedValue({ alreadyThere: false, differs: false, messageId: 'request-card' })

    expect(await runAppAction(action, context, run, undefined)).toMatchObject({ installed: true, message_id: 'request-card', file_path: packed.file_path, next: 'Installed.' })
    expect(run.mock.calls.map(([input]) => (input as { action: string }).action)).toEqual(['pack_market', 'install'])
    expect(chat.sendCard).toHaveBeenCalledOnce()
  })

  it('installs nothing and sends nothing when the market version cannot be fetched', async () => {
    const action = { action: 'install', chat_id: 'storage-chat', market: 'gone' }
    const run = vi.fn(async (_input: unknown) => { throw new Error('Extension gone@1.0.0 is no longer available') })
    await expect(runAppAction(action, context, run, undefined)).rejects.toThrow('no longer available')
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'pack_market', market: 'gone' }, undefined)
    expect(chat.sendCard).not.toHaveBeenCalled()
  })

  it('makes the data file under the name the App opens in a chat (chatFile), whatever the file is called, in its .appdata folder', async () => {
    const action = { action: 'install', chat_id: 'storage-chat', market: 'jianghu', data: { file_path: '/fixture/save.jianghu.json', file_name: 'journey.jianghu.json' } }
    const installed = { installed: true, id: 'jianghu', tabs: [{ tab_kind: 'jianghu.main' }, { tab_kind: 'jianghu.world', chat_files: ['.jianghu.json'], chat_file: '西游.jianghu.json' }] }
    const packed = { file_path: '/fixture/jianghu.guguext', file_name: 'jianghu.guguext', sha256: 'fixture' }
    const run = vi.fn(async (input: unknown) => (input as { action: string }).action === 'install' ? installed : packed)
    chat.dataFile.mockResolvedValue({ item: { id: 'fixture-save', chat_id: 'storage-chat' }, link: 'gugu-file://fixture-save', reused: true })
    chat.sendCard.mockResolvedValue({ alreadyThere: false, differs: false, messageId: 'card' })

    const answer = await runAppAction(action, context, run, undefined)
    expect(chat.dataFile).toHaveBeenCalledExactlyOnceWith(context, { chatId: 'storage-chat', filePath: '/fixture/save.jianghu.json', fileName: '西游.jianghu.json', folder: '.appdata/jianghu' })
    expect(answer).toMatchObject({ data_file: { reused: true }, message_id: 'card', file_path: packed.file_path })
    expect(run.mock.calls.map(([input]) => (input as { action: string }).action)).toEqual(['install', 'pack_installed'])
    expect(chat.sendCard).toHaveBeenCalledOnce()
  })
})
