// @vitest-environment jsdom
import { requestGroupAgentCreation } from '@/lib/uiEvents'
import { act, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMessageComposer } from '../../../../apps/desktop/src/components/chat/ChatMessageComposer'
import { useChatDraftState } from '../../../../apps/desktop/src/components/chat/useChatDraft'
import type { ChatMessageComposerProps } from '../../../../apps/desktop/src/components/chat/chatComposerModels'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { readComposer, writeComposer } from '../../../support/composerEditor'
import { plainTextDoc, serializeDoc } from '../../../../packages/session-ui/src/react/components/prompt-editor/serialize'
import { useChatStore, useDraftStore, ChatStoreProvider } from '../../../../apps/desktop/src/store/chatContext'
import { chat, chatStore, clickElement, device } from '../../../support/testHarness'
import { setComposerVerb, takeComposerCarry } from '../../../../apps/desktop/src/lib/composerVerbBridge'
import { ChatLineScope } from '../../../../apps/desktop/src/store/chatLineScope'
import { ShareIntakeSheet } from '../../../../apps/desktop/src/mobile/share-intake/ShareIntakeSheet'
import { DevicesContext, useDevicesStore } from '../../../../apps/desktop/src/store/devicesContext'
import { PhoneGroupAgentCreation } from '../../../../apps/desktop/src/mobile/chat/PhoneNewSession'
import * as sessionRpc from '../../../../apps/desktop/src/components/session-watch/sessionpage-rpc'

// The group has one of my folders mounted on 'machine': a group task starts only in one of the group's folders.
// The page reads the remembered folder from the account's own settings: none here (❌ a read to the network, refused and
// retried, that keeps the place unread for seconds).
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }))
vi.mock('@/lib/groups/inviteConfirm', async (original) => ({ ...await original<object>(), confirmNewAgent: async () => ({ confirmed: false }) }))
vi.mock('@/lib/groups/groupMounts', async original => ({ ...await original<object>(),
  useAgentCreationMounts: (chatId: string | null) => chatId === 'chat'
    ? { state: 'value', value: [{ chatId, deviceId: 'machine', path: '/fixture', createdAt: '2026-12-04T00:00:00.000Z' }], stale: false, error: null }
    : { state: 'unknown' },
}))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  ensureAgentHomeImported: async () => undefined,
}))


let harness: ReturnType<typeof createReactHarness>
const input = () => harness.container.querySelector<HTMLElement>('[data-testid="chat-composer"]')!
type Editor = { commands: { setContent(content: ReturnType<typeof plainTextDoc>, options: { emitUpdate: boolean }): void }; state: { doc: Parameters<typeof serializeDoc>[0] } }
const editor = () => (input() as HTMLElement & { editor: Editor }).editor
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); setComposerVerb('chat', null); takeComposerCarry('chat') })

let store: ReturnType<typeof useChatStore>
function Actions() { store = useChatStore(); return null }
async function renderComposer(onSend = vi.fn(async () => {})) {
  await renderWithAppProviders(harness, <><Actions /><ChatMessageComposer chatId="chat" onSend={onSend} /></>)
}
async function send() {
  await act(async () => { harness.container.querySelector<HTMLButtonElement>('[data-slot="composer-bar"] button[aria-label="发送消息"]')!.click() })
}

describe('chat editor draft writes', () => {
  it('keeps the exact draft live without committing toolbar updates for more ordinary characters', async () => {
    const commits: string[] = []
    let draft!: ReturnType<typeof useChatDraftState>
    function Toolbar() {
      draft = useChatDraftState('chat')
      const shape = useSyncExternalStore(draft.live.subscribe, draft.live.shape)
      useLayoutEffect(() => { commits.push(shape) })
      return null
    }
    await renderWithAppProviders(harness, <Toolbar />)
    await act(async () => { draft.setText(' ') })
    await act(async () => { draft.setText(' h') })
    const atFirstWord = commits.length
    await act(async () => { draft.setText(' he') })
    await act(async () => { draft.setText(value => value + 'llo') })
    expect(draft.live.read()).toBe(' hello')
    expect(commits).toHaveLength(atFirstWord)
    await act(async () => { draft.setText('') })
    expect(commits).toContain('whitespace')
    expect(commits.at(-1)).toBe('empty')
  })

  it('keeps editor input that advances after React renders but before passive effects run', async () => {
    let advance!: () => void
    function LaterInput({ pending }: { pending: boolean }) {
      useLayoutEffect(() => {
        if (pending) editor().commands.setContent(plainTextDoc('ni hao'), { emitUpdate: false })
      }, [pending])
      return null
    }
    function Fixture() {
      const [pending, setPending] = useState(false)
      advance = () => setPending(true)
      return <><ChatMessageComposer chatId="chat" onSend={async () => {}} /><LaterInput pending={pending} /></>
    }
    await renderWithAppProviders(harness, <Fixture />)
    await act(async () => { writeComposer(input(), 'ni ha'); advance() })
    expect(readComposer(input())).toBe('ni hao')
  })

  it('inserts multiline program content after live unsaved input without replacing its mention nodes', async () => {
    await renderComposer()
    await act(async () => { store.writeDraft('chat', 'draft @[document](gugu-file://0c000000-0000-4000-8000-0000000000a1)') })
    const before = readComposer(input())
    const mention = editor().state.doc.firstChild!.lastChild!
    await act(async () => { store.writeDraft('chat', { at: 'end', text: 'App line 1\nApp line 2' }) })
    expect(readComposer(input())).toBe(`${before}\nApp line 1\nApp line 2`)
    expect(editor().state.doc.firstChild!.lastChild).toBe(mention)
    expect(mention.type.name).toBe('mention')
  })

  it('clears the live editor as soon as an accepted send begins', async () => {
    const onSend = vi.fn(async () => {})
    await renderComposer(onSend)
    await act(async () => { writeComposer(input(), 'send this') })
    await send()
    expect(onSend).toHaveBeenCalledWith('send this', expect.any(Object))
    expect(readComposer(input())).toBe('')
  })

  it('prepends a failed send to newer live typing instead of replacing the document', async () => {
    let reject!: (reason: Error) => void
    await renderComposer(vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail })))
    await act(async () => { writeComposer(input(), 'original') })
    await send()
    await act(async () => { writeComposer(input(), 'newer'); reject(new Error('send refused')) })
    expect(readComposer(input())).toBe('original\nnewer')
  })

  it('passes readiness to the text delivery and clears the composer before readiness runs', async () => {
    const beforeSend = vi.fn(async () => {})
    const onSend = vi.fn(async () => {})
    await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" beforeSend={beforeSend} onSend={onSend} />)
    await act(async () => { writeComposer(input(), 'ready later') })
    await send()

    expect(onSend).toHaveBeenCalledExactlyOnceWith('ready later', expect.objectContaining({ beforeDeliver: beforeSend }))
    expect(beforeSend).not.toHaveBeenCalled()
    expect(readComposer(input())).toBe('')
  })

  it('reuses the submission id when retrying the restored text unchanged', async () => {
    const onSend = vi.fn<ChatMessageComposerProps['onSend']>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
    await renderWithAppProviders(harness, <ChatMessageComposer chatId="chat" onSend={onSend} />)
    await act(async () => { writeComposer(input(), 'send again') })
    await send()
    expect(readComposer(input())).toBe('send again')
    await send()

    expect(onSend).toHaveBeenCalledTimes(2)
    const firstId = onSend.mock.calls[0][1]?.clientMessageId
    expect(firstId).toEqual(expect.any(String))
    expect(onSend.mock.calls[1][1]?.clientMessageId).toBe(firstId)
    expect(readComposer(input())).toBe('')
  })

  it('restores a failed message only to its original chat when the composer switches', async () => {
    let reject!: (reason: Error) => void
    let choose!: (chatId: string) => void
    const onSend = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail }))
    function Host() {
      const drafts = useDraftStore()
      const [base] = useState(chatStore)
      const [chatId, setChatId] = useState('chat')
      choose = setChatId
      return <ChatStoreProvider value={{ ...base, ...drafts }}><ChatMessageComposer chatId={chatId} onSend={onSend} /></ChatStoreProvider>
    }
    await renderWithAppProviders(harness, <Host />)
    await act(async () => { writeComposer(input(), 'first chat only') })
    await send()
    await act(async () => { choose('other') })
    await act(async () => { writeComposer(input(), 'different draft'); reject(new Error('send refused')) })
    expect(readComposer(input())).toBe('different draft')
    await act(async () => { choose('chat') })
    expect(readComposer(input())).toBe('first chat only')
  })

  it('returns the new-task draft directly to the editor when the task is cancelled', async () => {
    await renderComposer()
    await act(async () => { setComposerVerb('chat', 'task') })
    await act(async () => { setComposerVerb('chat', null, 'returned task text') })
    expect(readComposer(input())).toBe('returned task text')
  })

  it('keeps the live group message draft when the separate creation sheet sends a task', async () => {
    const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')!
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 412 })
    const created = vi.spyOn(sessionRpc, 'createSession').mockResolvedValue({ conversationId: 'session', projectId: 'project', title: 'Task', taskMessageId: 'card', session: { conversationId: 'session', projectId: 'project', title: 'Task', harness: 'codex', runtime: 'acp', agentStatus: null, lastInteractedAt: null, supported: true } })
    vi.spyOn(sessionRpc, 'fetchCreateOptions').mockResolvedValue({ projects: [], lastUsed: null, harnesses: [
      { id: 'codex', name: 'Codex', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: ['full-access'] },
    ] })
    vi.spyOn(sessionRpc, 'fetchCreateModels').mockResolvedValue({ harness: 'codex', transport: 'acp', models: [], efforts: [], selected: null, selectedEffort: null, harnessState: 'unknown', harnessReason: null, guguReason: null })
    // The group's folder is already the root of a project on that computer.
    vi.spyOn(sessionRpc, 'machineRpc').mockReturnValue({ projects: {
      inspectProjectPath: async () => ({ isDirectory: true, existingProject: { id: 'project' }, existingFolderPath: '/fixture' }),
      listProjectFolders: async () => ({ success: true, data: [{ kind: 'root', path: '/fixture' }] }),
    } } as unknown as ReturnType<typeof sessionRpc.machineRpc>)
    function Host() {
      const base = useDevicesStore()
      return <DevicesContext.Provider value={{ ...base, devices: [device('machine', [])] }}><ChatMessageComposer chatId="chat" isGroupChat onSend={async () => {}} /><PhoneGroupAgentCreation chatId="chat" /></DevicesContext.Provider>
    }
    try {
      await import('@/mobile/agent-watch/CreateSessionPage')
      await renderWithAppProviders(harness, <Host />)
      const chatInput = input()
      await act(async () => { writeComposer(chatInput, 'group message draft'); requestGroupAgentCreation('chat') })
      const sheet = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-page"]')!
      await act(async () => { writeComposer(sheet.querySelector<HTMLElement>('[contenteditable="true"]')!, 'phone task draft') })
      await clickElement(sheet.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!)
      expect(created).toHaveBeenCalledWith('machine', expect.objectContaining({ chatId: 'chat', taskChatId: 'chat', projectId: 'project', cwd: '/fixture', prompt: 'phone task draft' }), false)
      expect(document.querySelector('[data-testid="agent-watch-create-page"]')).toBeNull()
      expect(input()).toBe(chatInput)
      expect(readComposer(chatInput)).toBe('group message draft')
    } finally { Object.defineProperty(window, 'innerWidth', width) }
  })

  it('hydrates closed-chat writes once and preserves each chat on switching', async () => {
    let choose!: (chatId: string) => void
    function Host() {
      const drafts = useDraftStore()
      const [base] = useState(chatStore)
      const [chatId, setChatId] = useState('chat')
      choose = setChatId
      return <ChatStoreProvider value={{ ...base, ...drafts }}><Actions /><ChatMessageComposer chatId={chatId} onSend={async () => {}} /></ChatStoreProvider>
    }
    await renderWithAppProviders(harness, <Host />)
    await act(async () => { store.writeDraft('other', 'closed draft'); writeComposer(input(), 'unflushed input') })
    await act(async () => { choose('other') })
    expect(readComposer(input())).toBe('closed draft')
    await act(async () => { store.writeDraft('other', { at: 'end', text: 'inserted' }); choose('chat') })
    expect(readComposer(input())).toBe('unflushed input')
    await act(async () => { choose('other') })
    expect(readComposer(input())).toBe('closed draft\ninserted')
  })

  it('reuses the account writer inside a scoped group or assistant conversation', async () => {
    let scoped!: ReturnType<typeof useChatStore>
    function ScopeActions() { scoped = useChatStore(); return null }
    await renderWithAppProviders(harness, <><Actions /><ChatLineScope chatId="chat"><ScopeActions /><ChatMessageComposer chatId="chat" onSend={async () => {}} /></ChatLineScope></>,
      { chat: { activeChatId: null, activeChat: null, chats: [chat({ id: 'chat', kind: 'group' })] } })
    expect(scoped.activeChatId).toBe('chat')
    expect(scoped.activeChat?.id).toBe('chat')
    expect(store.activeChatId).toBeNull()
    await act(async () => { writeComposer(input(), 'unsaved'); store.writeDraft('chat', { at: 'end', text: 'from outside the scope' }) })
    expect(readComposer(input())).toBe('unsaved\nfrom outside the scope')
  })

  it('stages a phone share once after existing live input, even when the target is activated twice', async () => {
    const shared = new File(['shared'], 'shared.txt')
    const onDone = vi.fn()
    await renderWithAppProviders(harness, <><Actions /><ChatMessageComposer chatId="chat" onSend={async () => {}} />
      <ShareIntakeSheet share={{ text: 'shared text', files: [shared], failures: [] }} open onDone={onDone} onClosed={() => {}} /></>,
    { chat: { chats: [chat({ id: 'chat', name: 'Share target', kind: 'group' })], drafts: { chat: 'old snapshot' } } })
    await act(async () => { writeComposer(input(), 'live phone input') })
    const target = [...document.querySelectorAll<HTMLElement>('[data-pick-row]')].find((row) => row.textContent?.includes('Share target'))!
    await act(async () => { target.click(); target.click() })
    expect(readComposer(input())).toBe('live phone input\nshared text')
    expect(onDone).toHaveBeenCalledOnce()
  })
})
