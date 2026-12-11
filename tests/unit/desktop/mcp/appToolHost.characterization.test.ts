import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuguMcpContext } from '../../../../apps/desktop/electron/acp-engine-utils'
import { runAppAction } from '../../../../apps/desktop/electron/mcp/app-tool-host'
import { setAppCheckAvailable } from '../../../../apps/desktop/electron/mcp/gugu-app-tool'

const chat = vi.hoisted(() => ({ sendCard: vi.fn(), widgetScope: vi.fn(), attachment: vi.fn(), dataFile: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs', () => ({
  sendAppCardOf: chat.sendCard,
  appAttachmentOf: chat.attachment,
  widgetCheckScopeOf: chat.widgetScope,
  groupDataFileOf: chat.dataFile,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/app-tool-host', () => ({
  runHumanToolAction: vi.fn(),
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
  beforeEach(() => { chat.sendCard.mockReset(); chat.widgetScope.mockReset(); chat.attachment.mockReset(); chat.dataFile.mockReset() })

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

  it('uses the resolved widget scope and rejects a caller-supplied conflicting tab kind', async () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const widget = { item_id: 'fixture-widget' }
    const scope = { tabKind: 'example.main', chatId: 'storage-chat', widget }
    chat.widgetScope.mockResolvedValue(scope)
    const run = vi.fn(async (_action: unknown) => 'checked')
    const action = { action: 'check', message_id: `msg:${id}` }

    expect(await runAppAction(action, context, run, undefined)).toBe('checked')
    expect(chat.widgetScope).toHaveBeenCalledExactlyOnceWith(context, { messageId: id })
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'check', tab_kind: scope.tabKind, chat_id: scope.chatId, widget,
    }, undefined)
    run.mockClear()
    await expect(runAppAction({ ...action, tab_kind: 'another.main' }, context, run, undefined))
      .rejects.toThrow('this widget uses example.main, not another.main')
    expect(run).not.toHaveBeenCalled()
  })

  it('makes the data file under the name the App opens in a chat (chatFile), whatever the file is called, in its .appdata folder', async () => {
    const action = { action: 'install', chat_id: 'storage-chat', market: 'jianghu', data: { file_path: '/fixture/save.jianghu.json', file_name: 'journey.jianghu.json' } }
    const installed = { installed: true, id: 'jianghu', tabs: [{ tab_kind: 'jianghu.main' }, { tab_kind: 'jianghu.world', chat_files: ['.jianghu.json'], chat_file: '西游.jianghu.json' }] }
    const packed = { file_path: '/fixture/jianghu.guguext', file_name: 'jianghu.guguext', sha256: 'fixture' }
    const run = vi.fn(async (input: unknown) => (input as { action: string }).action === 'install' ? installed : packed)
    chat.dataFile.mockResolvedValue({ item: { id: 'fixture-save', chat_id: 'storage-chat' }, link: 'gugu-file://fixture-save', reused: true })
    chat.sendCard.mockResolvedValue({ alreadyThere: false, differs: false, messageId: 'card' })

    setAppCheckAvailable(true)
    try {
      const answer = await runAppAction(action, context, run, undefined)
      expect(chat.dataFile).toHaveBeenCalledExactlyOnceWith(context, { chatId: 'storage-chat', filePath: '/fixture/save.jianghu.json', fileName: '西游.jianghu.json', folder: '.appdata/jianghu' })
      expect(answer).toMatchObject({ data_file: { reused: true }, message_id: 'card', file_path: packed.file_path })
      expect(run.mock.calls.map(([input]) => (input as { action: string }).action)).toEqual(['install', 'pack_installed'])
      expect(chat.sendCard).toHaveBeenCalledOnce()
    } finally {
      setAppCheckAvailable(false)
    }
  })
})
