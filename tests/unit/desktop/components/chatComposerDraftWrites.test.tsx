// @vitest-environment jsdom
import { requestGroupAgentCreation } from '@/lib/uiEvents'
import { act, useLayoutEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMessageComposer } from '../../../../apps/desktop/src/components/chat/ChatMessageComposer'
import type { ChatMessageComposerProps } from '../../../../apps/desktop/src/components/chat/chatComposerModels'
import { createReactHarness, renderWithAppProviders } from '../../../support/testHarness'
import { readComposer, writeComposer } from '../../../support/composerEditor'
import { plainTextDoc, serializeDoc } from '../../../../packages/session-ui/src/react/components/prompt-editor/serialize'
import { useChatStore, useTextDraftStore, ChatStoreProvider } from '../../../../apps/desktop/src/store/chatContext'
import { chat, chatStore, clickElement, device } from '../../../support/testHarness'
import { setComposerVerb, takeComposerCarry } from '../../../../apps/desktop/src/lib/composerVerbBridge'
import { ChatLineScope } from '../../../../apps/desktop/src/store/chatLineScope'
import { ShareIntakeContent } from '../../../../apps/desktop/src/mobile/share-intake/ShareIntakeSheet'
import { landPendingStarters } from '../../../../apps/desktop/src/lib/starterContinuation'
import { DevicesContext, useDevicesStore } from '../../../../apps/desktop/src/store/devicesContext'
import { PhoneGroupAgentCreation } from '../../../../apps/desktop/src/mobile/chat/PhoneNewSession'
import * as sessionRpc from '../../../../apps/desktop/src/components/session-watch/sessionpage-rpc'
import { runInAction } from 'mobx'
import { accountProjectsStore } from '@/session/renderer/features/projects/stores/account-projects-store'

vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  ensureAgentHomeImported: async () => undefined,
}))

// The task folder card's project is the account project of this group (accountProjectsStore); 'machine' has its folder.
beforeEach(() => runInAction(() => {
  accountProjectsStore.list = [{ chatId: 'chat', name: 'Project', archived: false, activeAt: '2026-01-01T00:00:00.000Z', bindings: [{ deviceId: 'machine', localProjectId: 'project' }] }]
  accountProjectsStore.status = 'ready'
}))
afterEach(() => accountProjectsStore.clear())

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
    await act(async () => { store.writeDraft('chat', 'draft @[document](gugu-file://0c000000-0000-4000-8000-0000000000a1?v=7)') })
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
      const drafts = useTextDraftStore()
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
    const created = vi.spyOn(sessionRpc, 'createSession').mockResolvedValue({ conversationId: 'session', projectId: 'project', title: 'Task', taskMessageId: 'card' })
    vi.spyOn(sessionRpc, 'fetchCreateOptions').mockResolvedValue({ projects: [], lastUsed: null, harnesses: [
      { id: 'codex', name: 'Codex', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: ['full-access'] },
    ] })
    vi.spyOn(sessionRpc, 'fetchCreateModels').mockResolvedValue({ harness: 'codex', transport: 'acp', models: [], efforts: [], selected: null, selectedEffort: null, harnessState: 'unknown', harnessReason: null, guguReason: null })
    function Host() {
      const base = useDevicesStore()
      return <DevicesContext.Provider value={{ ...base, devices: [device('machine', [], { projects: [{
        localProjectId: 'project', name: 'Project', rootPath: '/project', createdAt: '2026-10-26T00:00:00Z', chatId: 'chat',
        folders: [{ workspaceId: 'workspace', kind: 'root', path: '/project', attachedAt: null }],
      }] })] }}><ChatMessageComposer chatId="chat" isGroupChat onSend={async () => {}} /><PhoneGroupAgentCreation chatId="chat" name="Project group" /></DevicesContext.Provider>
    }
    try {
      await import('@/mobile/agent-watch/CreateSessionPage')
      await renderWithAppProviders(harness, <Host />)
      const chatInput = input()
      await act(async () => { writeComposer(chatInput, 'group message draft'); requestGroupAgentCreation('chat') })
      const sheet = document.querySelector<HTMLElement>('[data-testid="phone-group-agent-sheet"]')!
      await clickElement(sheet.querySelector<HTMLElement>('[data-testid="agent-watch-create-folder"]')!)
      await clickElement(document.querySelector<HTMLElement>('[data-testid="phone-task-folder-card"] [data-testid="project-folder-paper"]')!)
      await act(async () => { writeComposer(sheet.querySelector<HTMLElement>('[contenteditable="true"]')!, 'phone task draft') })
      await clickElement(sheet.querySelector<HTMLButtonElement>('button[aria-label="发送消息"]')!)
      expect(created).toHaveBeenCalledWith('machine', expect.objectContaining({ chatId: 'chat', taskChatId: 'chat', prompt: 'phone task draft' }))
      expect(document.querySelector('[data-testid="phone-group-agent-sheet"]')).toBeNull()
      expect(input()).toBe(chatInput)
      expect(readComposer(chatInput)).toBe('group message draft')
    } finally { Object.defineProperty(window, 'innerWidth', width) }
  })

  it('hydrates closed-chat writes once and preserves each chat on switching', async () => {
    let choose!: (chatId: string) => void
    function Host() {
      const drafts = useTextDraftStore()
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

  it('appends a phone share to live input instead of the older persisted draft', async () => {
    const shared = new File(['shared'], 'shared.txt')
    const onDone = vi.fn()
    await renderWithAppProviders(harness, <><Actions /><ChatMessageComposer chatId="chat" onSend={async () => {}} />
      <ShareIntakeContent share={{ text: 'shared text', files: [shared], failures: [] }} onDone={onDone} /></>,
    { chat: { chats: [chat({ id: 'chat', name: 'Share target', kind: 'group' })], drafts: { chat: 'old snapshot' } } })
    await act(async () => { writeComposer(input(), 'live phone input') })
    const target = [...harness.container.querySelectorAll<HTMLElement>('[role="button"], button')].find((button) => button.textContent?.includes('Share target'))!
    await clickElement(target)
    expect(readComposer(input())).toBe('live phone input\nshared text')
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('lands a pending starter directly into a mounted editor and consumes its durable pointer', async () => {
    await renderComposer()
    const key = 'gugu:agent-provision:starter:owner'
    window.localStorage.setItem(key, JSON.stringify([{ version: 1, ownerUserId: 'owner', operationId: 'operation', groupChatId: 'chat', starter: '  opening task  ' }]))
    await act(async () => { await landPendingStarters(store.writeDraft, async () => 'owner') })
    expect(readComposer(input())).toBe('  opening task  ')
    expect(window.localStorage.getItem(key)).toBeNull()
  })
})
