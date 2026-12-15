import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { runInAction } from 'mobx'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store'
import { sessionNavigationFocus } from '@renderer/features/sidebar/session-navigation-focus'
import { readNativeOfflineDraft, writeNativeOfflineDraft } from '@/lib/nativeOfflineDraft'
import { machineRegistry } from '@renderer/lib/machine-routing'
import { changed, state as sessionInputs } from '@/lib/outbox/kinds/sessionInput'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { requestComposerEntryFocus } from '@/lib/composerEntryFocus'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'

/**
 * A file open beside the chat, a file-tree row clicked (focus layer = nav), then the first click into the editor:
 * that focusin flips the layer back to composer. The flip only reports where the user put focus, so the composer
 * must leave the keyboard in the editor (the first keystrokes went into the chat). A flip made by navigation —
 * focus on a session row — is still a request the composer answers.
 */

const active = vi.hoisted(() => ({ store: null as unknown }))
vi.mock('@renderer/features/tabs/pane-context', () => ({
  PaneContext: React.createContext(null),
  PaneProvider: ({ children }: { children: React.ReactNode }) => children,
  usePaneContext: () => ({ isFocusedPane: React.useContext(SurfaceShownContext), pane: { resolvedTabs: [{ isActive: true, kind: 'acp-chat', resource: { store: active.store } }] } }),
}))
// A picture test holds its folder placement open: a signed-in owner, and a placement that never finishes.
const held = vi.hoisted(() => ({ placement: false }))
vi.mock('@/lib/sessionPublication', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/sessionPublication')>()
  return { ...real, getRendererSession: () => held.placement ? { user: { id: 'composer-draft-test' } } as never : real.getRendererSession() }
})
vi.mock('@renderer/lib/shell-port', async (importOriginal) => {
  const real = await importOriginal<typeof import('@renderer/lib/shell-port')>()
  return { ...real, shellPort: () => held.placement ? { ...real.shellPort(), ensureAgentAddress: async () => ({ chatId: 'composer-draft-chat' }) } as never : real.shellPort() }
})
vi.mock('@/lib/attachmentsEndpoint', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/attachmentsEndpoint')>()
  return { ...real, placeFolderFile: (...args: Parameters<typeof real.placeFolderFile>) => held.placement ? new Promise<never>(() => {}) : real.placeFolderFile(...args) }
})
vi.mock('@renderer/lib/chat/use-session-chat-layout', () => ({ useSessionChatLayout: () => ({ preset: 'single', userGutter: 0 }) }))
vi.mock('@renderer/features/integrations/use-connected-issue-providers', () => ({ useConnectedIssueProviders: () => ({ connectedProviders: [], isProviderUsable: () => false }) }))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({ usePromptLibrary: () => ({ value: [] }) }))
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', value: [], stale: false, error: null }), useAgent: () => ({ state: 'unknown' }), useAgentIcon: () => undefined,
}))

Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: { invoke: async () => [], eventOn: () => () => {}, eventSend: () => {}, getPathForFile: () => '',
    subscribeAppActive: (listener: (active: boolean) => void) => { listener(true); return () => {} },
  },
})
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store')
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state')
const { AcpChatPanel } = await import('@renderer/features/sessions/acp/acp-chat-panel')
let root: Root | null = null
let host: HTMLDivElement | null = null
let beside: HTMLDivElement | null = null
let store: InstanceType<typeof AcpChatStore> | null = null
let client: QueryClient | null = null

function closeChat() {
  root?.unmount()
  host?.remove()
  beside?.remove()
  store?.dispose()
  client?.clear()
  root = host = beside = store = client = null
  active.store = null
  runInAction(() => { sessionNavigationFocus.focusLayer = 'composer' })
}
afterEach(closeChat)

/** The chat, mounted while the focus layer is nav, next to a file editor and a session row. */
async function mountChat(project = 'project', bootstrapped = true) {
  machineRegistry.claimLocal(['project'])
  registerSessionLocaleResources()
  setLocalePreference('en-US')
  runInAction(() => { sessionNavigationFocus.focusLayer = 'nav' })
  store = new AcpChatStore('editor-focus', project)
  active.store = store
  const current = store
  if (bootstrapped) runInAction(() => {
    (current as unknown as { _bootstrapped: boolean })._bootstrapped = true
    current.historyLoading = false
  })
  beside = document.createElement('div')
  beside.innerHTML = '<div role="treeitem" tabindex="0" data-testid="session-row">Codex 1</div>'
    + '<div class="cm-editor"><div class="cm-content" contenteditable="true" data-testid="file-editor">code</div></div>'
  document.body.appendChild(beside)
  host = document.createElement('div')
  host.className = 'emlight gugu-skin'
  host.style.height = '600px'
  document.body.appendChild(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(host)
  renderChat(true)
  const composer = page.getByTestId('prompt-editor')
  await until('the real composer is mounted', () => composer.query() !== null)
  return {
    composer: composer.element() as HTMLElement,
    fileEditor: page.getByTestId('file-editor').element() as HTMLElement,
    sessionRow: page.getByTestId('session-row').element() as HTMLElement,
  }
}

function renderChat(shown: boolean) {
  root!.render(chatTree(shown))
}

function chatTree(shown: boolean) {
  return (<SurfaceShownContext.Provider value={shown}><LocalizationProvider><QueryClientProvider client={client!}><MessageProvider locale="en-US" translate={translateSessionMessage}><AcpChatPanel /></MessageProvider></QueryClientProvider></LocalizationProvider></SurfaceShownContext.Provider>)
}

/** Focus lands on `element`, then the layer leaves nav (what the focusin listener / a row click does). */
function leaveNavWithFocusOn(element: HTMLElement) {
  element.focus()
  runInAction(() => { sessionNavigationFocus.focusLayer = 'composer' })
}

const frames = (n: number) => new Promise<void>((resolve) => {
  const step = () => (n-- <= 0 ? resolve() : requestAnimationFrame(step))
  step()
})

describe('composer auto-focus answers the layer leaving nav only as a request', () => {
  it('the first click into a file beside the chat keeps the keyboard in the file', async () => {
    const { fileEditor } = await mountChat()
    leaveNavWithFocusOn(fileEditor)
    await frames(5)
    expect(document.activeElement).toBe(fileEditor)
  })

  it('a session row clicked still hands the keyboard to the composer', async () => {
    const { composer, sessionRow } = await mountChat()
    expect(document.activeElement).not.toBe(composer)
    leaveNavWithFocusOn(sessionRow)
    await until('the composer takes the keyboard', () => document.activeElement === composer)
  })

  it('returning to the retained pane restores focus without remounting the composer or clearing its draft', async () => {
    const { composer, sessionRow } = await mountChat()
    leaveNavWithFocusOn(sessionRow)
    await until('initial composer focus', () => document.activeElement === composer)
    await page.getByTestId('prompt-editor').fill('Retained draft')
    renderChat(false)
    await frames(3)
    sessionRow.focus()
    expect(sessionNavigationFocus.focusLayer).toBe('composer')
    renderChat(true)
    await until('the retained composer takes focus on return', () => document.activeElement === composer)
    expect(page.getByTestId('prompt-editor').element()).toBe(composer)
    expect(composer.textContent).toBe('Retained draft')
  })

  it('returning in the navigation layer keeps the keyboard on the row', async () => {
    const { composer, sessionRow } = await mountChat()
    renderChat(false)
    await frames(3)
    sessionRow.focus()
    renderChat(true)
    await frames(5)
    expect(document.activeElement).toBe(sessionRow)
    expect(document.activeElement).not.toBe(composer)
  })

  it('an explicit entry into the same retained session focuses it even when its pane is already active', async () => {
    const { composer, sessionRow } = await mountChat()
    leaveNavWithFocusOn(sessionRow)
    await until('initial composer focus', () => document.activeElement === composer)
    sessionRow.focus()
    requestComposerEntryFocus('session:editor-focus')
    await until('the explicit same-session entry takes focus', () => document.activeElement === composer)
    const file = page.getByTestId('file-editor').element() as HTMLElement
    leaveNavWithFocusOn(file)
    await frames(5)
    expect(document.activeElement).toBe(file)
  })

  it('returning while the file editor holds focus does not take its keyboard', async () => {
    const { fileEditor } = await mountChat()
    renderChat(false)
    await frames(3)
    leaveNavWithFocusOn(fileEditor)
    renderChat(true)
    await frames(5)
    expect(document.activeElement).toBe(fileEditor)
  })
})

async function workingComposer(current: InstanceType<typeof AcpChatStore>) {
  runInAction(() => {
    current.session = {
      config: { current: () => ({
        modelOptions: null, modeOptions: null, efforts: null, fastMode: null,
        availableCommands: [], acceptsImagePrompts: false, canRevert: false,
      }) },
      sessionState: { current: () => ({
        lifecycle: 'working', activeTurnId: 'active-turn', pendingPermissions: [], queuedPrompts: [],
        lastStopReason: null, lastTurnOutcome: 'none', backgroundAgentCount: 0, backgroundCommandCount: 0,
        isGenerating: true, canSubmit: true, canCancel: true,
      }) },
      usage: { current: () => null },
      canSyncDraft: () => false,
      dispose: () => {},
    } as never
  })
  await until('the working composer offers Stop', () => !!host?.querySelector('[data-composer-action="stop"]'))
}

function withDraftAccount() {
  const own = sessionInputs()
  const before = { accountId: own.accountId, valid: own.valid }
  Object.assign(own, { accountId: 'composer-draft-test', valid: () => true })
  onTestFinished(() => {
    closeChat()
    writeNativeOfflineDraft(null, 'editor-focus', '')
    Object.assign(own, before)
  })
  return own
}

it('queues with Mod+Enter and inserts with Enter while the agent works', async () => {
  withDraftAccount()
  await page.viewport(1100, 740)
  await mountChat()
  const current = store!
  const editor = page.getByTestId('prompt-editor')
  const draftAtAcceptance: (string | null)[] = []
  const submit = vi.spyOn(current, 'submitPrompt')
    .mockRejectedValueOnce(new Error('Disk write failed'))
    .mockImplementation(async (_text, _attachments, _id, _annotations, _insert, onAccepted) => {
      onAccepted?.()
      draftAtAcceptance.push(editor.element().textContent)
    })
  await workingComposer(current)

  await editor.fill('Queue this prompt')
  await userEvent.keyboard('{ControlOrMeta>}{Enter}{/ControlOrMeta}')
  await until('the first attempt reaches the failing send', () => submit.mock.calls.length === 1)
  await frames(2)
  expect(editor.element().textContent).toBe('Queue this prompt')
  expect(readNativeOfflineDraft(null, 'editor-focus')).toBe('Queue this prompt')

  await userEvent.keyboard('{ControlOrMeta>}{Enter}{/ControlOrMeta}')
  await until('the queue shortcut submits and clears the draft', () =>
    submit.mock.calls.length === 2 && editor.element().textContent === '')

  await editor.fill('Insert this prompt')
  await userEvent.keyboard('{Enter}')
  await until('Enter submits the next draft', () => draftAtAcceptance.length === 2)
  expect(draftAtAcceptance).toEqual(['', ''])
  expect(readNativeOfflineDraft(null, 'editor-focus')).toBe('')
  expect(submit.mock.calls.slice(1).map(([text, , , , insert]) => [text, insert])).toEqual([
    ['Queue this prompt', false],
    ['Insert this prompt', true],
  ])
})


describe('saved ACP text', () => {
  const id = 'editor-focus'
  const read = () => readNativeOfflineDraft(null, id)

  it.each(['typed', 'from offline'])('keeps %s text through a fresh store and clears only on edit', async source => {
    withDraftAccount()
    const text = 'Unsent draft'
    if (source === 'from offline') writeNativeOfflineDraft(null, id, text)
    const first = await mountChat()
    if (source === 'typed') await page.getByTestId('prompt-editor').fill(text)
    await until('draft reaches composer', () => first.composer.textContent === text && store?.draftText === text)
    const saved = read()
    closeChat()
    const next = await mountChat()
    await frames(2)
    expect({ saved, shown: next.composer.textContent }).toEqual({ saved: text, shown: text })
    renderChat(false)
    await frames(2)
    renderChat(true)
    await frames(2)
    expect(next.composer.textContent).toBe(text)
    await page.getByTestId('prompt-editor').fill('')
    await until('draft removed', () => read() === '')
  })

  it('keeps independent slots across account and session switches', async () => {
    const own = withDraftAccount()
    await mountChat()
    await page.getByTestId('prompt-editor').fill('First account')
    closeChat()
    expect(readNativeOfflineDraft(null, 'another-session')).toBe('')
    Object.assign(own, { accountId: 'other-composer-test' })
    expect(read()).toBe('')
    const other = await mountChat()
    expect(other.composer.textContent).toBe('')
    await page.getByTestId('prompt-editor').fill('Second account')
    closeChat()
    expect(read()).toBe('Second account')
    writeNativeOfflineDraft(null, id, '')
    Object.assign(own, { accountId: 'composer-draft-test' })
    const first = await mountChat()
    await until('original account restores its own draft', () => first.composer.textContent === 'First account')
    expect(read()).toBe('First account')
  })

  it.each(['restoring-project', 'project'])('rebinds to the actual device without a stale local copy: %s', async project => {
    withDraftAccount()
    const remote = 'remote-composer-test'
    try {
      await mountChat(project)
      const editor = page.getByTestId('prompt-editor')
      await editor.fill('Before registration')
      const before = read()
      runInAction(() => machineRegistry.register(remote, [id]))
      await frames(2)
      const bound = readNativeOfflineDraft(remote, id)
      await editor.fill('Edited remotely')
      closeChat()
      const next = await mountChat(project)
      await frames(2)
      expect({ before, bound, local: read(), remote: readNativeOfflineDraft(remote, id), restored: next.composer.textContent }).toEqual({
        before: project === 'project' ? 'Before registration' : '', bound: 'Before registration',
        local: '', remote: 'Edited remotely', restored: 'Edited remotely',
      })
    } finally {
      closeChat()
      writeNativeOfflineDraft(remote, id, '')
      machineRegistry.forgetMachine(remote)
    }
  })

  it('saves typing before the account is ready without another keystroke or carrying it to another account', async () => {
    const own = withDraftAccount()
    Object.assign(own, { accountId: null, valid: () => false })
    await mountChat()
    await page.getByTestId('prompt-editor').fill('Early edit')
    Object.assign(own, { accountId: 'composer-draft-test', valid: () => true })
    flushSync(() => changed())
    await frames(2)
    const saved = read()
    closeChat()
    Object.assign(own, { accountId: 'other-composer-test' })
    const other = await mountChat()
    await frames(2)
    expect([read(), other.composer.textContent]).toEqual(['', ''])
    closeChat()
    Object.assign(own, { accountId: 'composer-draft-test' })
    const next = await mountChat()
    await frames(2)
    expect([saved, next.composer.textContent]).toEqual(['Early edit', 'Early edit'])
  })

  it.each(['Send this', 'Different text'])('accepting A never clears the shared panel now showing B: %s', async second => {
    withDraftAccount()
    await mountChat()
    const first = store!
    await workingComposer(first)
    const editor = page.getByTestId('prompt-editor')
    let finish: (() => void) | undefined
    const send = vi.spyOn(first, 'submitPrompt').mockImplementationOnce((_text, _files, _id, _notes, _insert, accepted) =>
      new Promise<void>(resolve => { finish = () => { accepted?.(); resolve() } }))
    await editor.fill('Send this')
    await userEvent.keyboard('{Enter}')
    await until('A is waiting for acceptance', () => !!finish)
    const next = new AcpChatStore('session-two', 'project')
    try {
      runInAction(() => {
        (next as unknown as { _bootstrapped: boolean })._bootstrapped = true
        next.historyLoading = false
      })
      flushSync(() => renderChat(false))
      active.store = next
      flushSync(() => renderChat(true))
      await until('same panel now shows B', () => editor.query()?.textContent === '')
      await editor.fill(second)
      expect(readNativeOfflineDraft(null, next.sessionId)).toBe(second)
      finish!()
      await send.mock.results[0]!.value
      await frames(2)
      expect([first.draftText, read(), editor.element().textContent, next.draftText, readNativeOfflineDraft(null, next.sessionId)])
        .toEqual(['', '', second, second, second])
    } finally {
      closeChat()
      next.dispose()
      writeNativeOfflineDraft(null, next.sessionId, '')
    }
  })

  it('keeps host draft updates while the pane is hidden', async () => {
    withDraftAccount()
    await mountChat()
    await page.getByTestId('prompt-editor').fill('Old text')
    flushSync(() => renderChat(false))
    runInAction(() => { store!.draftText = 'Host edit' })
    expect(read()).toBe('Host edit')
    flushSync(() => renderChat(true))
    expect(store!.draftText).toBe('Host edit')
  })

  it.each(['hidden', 'unmounted', 'new text', 'same again', 'clear and retype', 'reopened edit', 'offline edit', 'new account', 'failed'] as const)('settles only the submitted slot after switching panes: %s', async change => {
    const own = withDraftAccount()
    await mountChat()
    const current = store!
    await workingComposer(current)
    const editor = page.getByTestId('prompt-editor')
    let finish: (() => void) | undefined
    const send = vi.spyOn(current, 'submitPrompt').mockImplementationOnce((_text, _files, _id, _notes, _insert, accepted) =>
      new Promise<void>((resolve, reject) => {
        finish = () => {
          if (change === 'failed') return reject(new Error('Write failed'))
          accepted?.()
          resolve()
        }
      }))
    await editor.fill('Send this')
    await userEvent.keyboard('{Enter}')
    await until('the outbox has the request', () => !!finish)
    if (change === 'clear and retype') {
      const version = current.draftSubmissionId
      await editor.fill('')
      expect(read()).toBe('')
      await editor.fill('Send this')
      expect(current.draftSubmissionId).not.toBe(version)
    } else flushSync(() => renderChat(false))
    if (change === 'unmounted') closeChat()
    if (change === 'reopened edit') {
      closeChat()
      await mountChat()
      await editor.fill('A new revision')
      await editor.fill('Send this')
    }
    if (change === 'new text' || change === 'same again') {
      flushSync(() => renderChat(true))
      await editor.fill('Keep this')
      if (change === 'same again') await editor.fill('Send this')
      flushSync(() => renderChat(false))
    }
    if (change === 'new account') {
      Object.assign(own, { accountId: 'other-composer-test' })
      writeNativeOfflineDraft(null, id, 'Send this')
    }
    if (change === 'offline edit') writeNativeOfflineDraft(null, id, 'Offline edit')
    finish!()
    await send.mock.results[0]!.value.catch(() => {})
    // A failed send puts its words back once the send has returned.
    if (change === 'failed') await until('the failed words are saved again', () => read() === 'Send this')
    const expected = { hidden: '', unmounted: '', 'new text': 'Keep this', 'same again': 'Send this', 'clear and retype': 'Send this', 'reopened edit': 'Send this', 'offline edit': 'Offline edit', 'new account': 'Send this', failed: 'Send this' }[change]
    const savedAfterAcceptance = read()
    if (change === 'new account') {
      expect(savedAfterAcceptance).toBe(expected)
      writeNativeOfflineDraft(null, id, '')
      Object.assign(own, { accountId: 'composer-draft-test' })
      expect(read()).toBe('')
      return
    }
    if (change === 'unmounted') await mountChat()
    else flushSync(() => renderChat(true))
    await frames(2)
    expect({ saved: savedAfterAcceptance, shown: editor.element().textContent }).toEqual({ saved: expected, shown: expected })
    expect(send).toHaveBeenCalledTimes(1)
    if (change === 'failed') {
      send.mockImplementationOnce(async (_text, _files, _id, _notes, _insert, accepted) => { accepted?.() })
      await editor.click()
      await userEvent.keyboard('{Enter}')
      await until('only the retry accepts and clears the draft', () => send.mock.calls.length === 2 && read() === '')
      expect(editor.element().textContent).toBe('')
      expect(send.mock.calls.map(([text]) => text)).toEqual(['Send this', 'Send this'])
    }
  })

  type EditorLocator = ReturnType<typeof page.getByTestId>
  type Step = (editor: EditorLocator) => Promise<void> | void
  type Tiptap = { view: { dispatch(tr: unknown): void }; state: { tr: { insertText(text: string, from: number): unknown } }; commands: { focus(at: 'end'): void }; on(event: 'destroy', run: () => void): void }
  const tiptapOf = (editor: EditorLocator) => (editor.element() as HTMLElement & { editor: Tiptap }).editor
  const steps = (...list: Step[]): Step => async editor => { for (const step of list) await step(editor) }
  const typeOn: Step = () => userEvent.keyboard(' and more')
  const composing = (type: 'compositionstart' | 'compositionend'): Step => editor => {
    editor.element().dispatchEvent(new CompositionEvent(type, { bubbles: true, data: '' }))
  }
  // Another writer clears the saved draft and writes these words: a version this editor never wrote.
  const rewrite = (text: string): Step => () => {
    writeNativeOfflineDraft(null, id, '')
    writeNativeOfflineDraft(null, id, text)
  }
  // The editor is torn down a tick after the unmount.
  const teardown: Step = async () => { closeChat(); await new Promise(resolve => setTimeout(resolve, 100)) }
  // The same store, a new editor.
  const remount: Step = async editor => {
    flushSync(() => root!.render(null))
    flushSync(() => renderChat(true))
    await until('the new editor is up', () => !!editor.query())
  }
  let twin: (() => void) | null = null
  // A second composer bound to the same store and slot.
  const second: Step = () => {
    const box = document.createElement('div')
    box.style.height = '600px'
    document.body.appendChild(box)
    const other = createRoot(box)
    flushSync(() => other.render(chatTree(true)))
    twin = () => { other.unmount(); box.remove(); twin = null }
  }
  const switchAccount: Step = async () => {
    const own = sessionInputs(), back = own.accountId
    onTestFinished(() => {
      closeChat()
      writeNativeOfflineDraft(null, id, '')
      Object.assign(own, { accountId: back })
      flushSync(() => changed())
    })
    Object.assign(own, { accountId: 'other-composer-test' })
    flushSync(() => changed())
    await frames(2)
  }
  // Between Enter and the outbox's acceptance: what the composer holds then is a new draft, never the sent words.
  const whileSending: Record<string, [before: Step, after: Step | null, expected: string]> = {
    'typed on': [typeOn, null, ' and more'],
    retyped: [async editor => { await editor.fill(''); await editor.fill('Send this again') }, null, 'Send this again'],
    'same words rewritten elsewhere': [steps(typeOn, rewrite('Send this and more')), null, 'Send this and more'],
    'rewritten elsewhere, then typed on': [steps(typeOn, rewrite('Send this and more'), editor => tiptapOf(editor).commands.focus('end'),
      () => userEvent.keyboard(' later')), null, 'Send this and more later'],
    'edited while composing': [steps(typeOn, composing('compositionstart')), steps(editor => {
      const tiptap = tiptapOf(editor)
      tiptap.view.dispatch(tiptap.state.tr.insertText('So', 1))
    }, composing('compositionend'), () => new Promise(resolve => setTimeout(resolve, 400))), 'So and more'],
    'unmounted while composing': [steps(typeOn, composing('compositionstart')), teardown, ' and more'],
    'unmounted before acceptance': [steps(typeOn, composing('compositionstart'), teardown), null, ' and more'],
    'remounted and retyped': [steps(typeOn, composing('compositionstart'), remount, async editor => {
      await editor.fill('')
      await editor.fill('Send this and more')
    }), null, 'Send this and more'],
    // The same, as the old editor is torn down: before anything queued by its teardown runs.
    'remounted and retyped at teardown': [steps(typeOn, composing('compositionstart'), async editor => {
      let retyped = false
      tiptapOf(editor).on('destroy', () => {
        flushSync(() => renderChat(true))
        store!.setDraftText('')
        store!.setDraftText('Send this and more')
        retyped = true
      })
      flushSync(() => root!.render(null))
      await until('the old editor is torn down and the words retyped', () => retyped)
    }), null, 'Send this and more'],
    'two editors on the slot': [steps(second, typeOn), () => twin?.(), ' and more'],
    'account switched, then typed': [steps(typeOn, switchAccount, editor => editor.fill('Send this and more')), null, 'Send this and more'],
  }

  it.each(Object.keys(whileSending))('keeps what the composer holds when the outbox accepts: %s', async change => {
    withDraftAccount()
    onTestFinished(() => twin?.())
    await mountChat()
    const current = store!
    await workingComposer(current)
    const editor = page.getByTestId('prompt-editor')
    let finish: (() => void) | undefined
    const send = vi.spyOn(current, 'submitPrompt').mockImplementationOnce((_text, _files, _id, _notes, _insert, accepted) =>
      new Promise<void>(resolve => { finish = () => { accepted?.(); resolve() } }))
    await editor.fill('Send this')
    await userEvent.keyboard('{Enter}')
    await until('the outbox has the request', () => !!finish)
    const [before, after, expected] = whileSending[change]!
    await before(editor)
    finish!()
    await send.mock.results[0]!.value
    await after?.(editor)
    if (!store) await mountChat()
    await frames(2)
    expect({ saved: read(), shown: editor.element().textContent, store: store!.draftText }).toEqual({ saved: expected, shown: expected, store: expected })
  })

  it.each([['', 'Send this'], ['and more', 'Send this\nand more'], ['  ', 'Send this']])(
    'empties the composer as the send leaves, and a failed send puts its words back ahead of what was typed since (%j)', async (typed, expected) => {
      withDraftAccount()
      await mountChat()
      const current = store!
      await workingComposer(current)
      const editor = page.getByTestId('prompt-editor')
      let fail: (() => void) | undefined
      vi.spyOn(current, 'submitPrompt').mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = () => reject(new Error('Write failed')) }))
      await editor.fill('Send this')
      await userEvent.keyboard('{Enter}')
      await until('the send is on its way', () => !!fail)
      expect([editor.element().textContent, current.draftText, read()]).toEqual(['', '', ''])
      if (typed) await userEvent.keyboard(typed)
      fail!()
      await until('the words are back', () => current.draftText === expected)
      await frames(2)
      const lines = [...editor.element().querySelectorAll('p')].map(line => line.textContent)
      expect({ saved: read(), lines }).toEqual({ saved: expected, lines: expected.split('\n') })
    })

  // A send the outbox turns down once `reject` is called.
  function rejectingSend(current: InstanceType<typeof AcpChatStore>) {
    let reject: (() => void) | undefined
    const send = vi.spyOn(current, 'submitPrompt').mockImplementationOnce(() =>
      new Promise<void>((_resolve, fail) => { reject = () => fail(new Error('Write failed')) }))
    return { leaving: () => !!reject, reject: () => reject!(), returned: () => send.mock.results[0]!.value.catch(() => {}) }
  }
  const lines = (editor: EditorLocator) => [...editor.element().querySelectorAll('p')].map(line => line.textContent)

  it.each(['pane closed', 'pane closed, slot written since', 'account switched and back'] as const)(
    'a rejected send returns its words to the slot it left: %s', async change => {
      const own = withDraftAccount()
      await mountChat()
      const current = store!
      await workingComposer(current)
      const editor = page.getByTestId('prompt-editor')
      const send = rejectingSend(current)
      await editor.fill('First words')
      await userEvent.keyboard('{Enter}')
      await until('the send is on its way', send.leaving)
      const back = own.accountId
      if (change === 'account switched and back') {
        await switchAccount(editor)
        await editor.fill('B words')
      } else closeChat()
      if (change === 'pane closed, slot written since') writeNativeOfflineDraft(null, id, 'Later')
      send.reject()
      await send.returned()
      // The composer handles the rejection once the send has returned.
      await frames(2)
      const expected = change === 'pane closed, slot written since' ? 'First words\nLater' : 'First words'
      if (change === 'account switched and back') {
        expect([read(), editor.element().textContent]).toEqual(['B words', 'B words'])
        Object.assign(own, { accountId: back })
        flushSync(() => changed())
      } else await mountChat()
      await until('the words are back in their slot', () => store!.draftText === expected)
      expect({ saved: read(), lines: lines(editor) }).toEqual({ saved: expected, lines: expected.split('\n') })
    })

  it.each([
    ['the next word is composing', async () => {
      await userEvent.keyboard('Next ')
      await cdp().send('Input.imeSetComposition', { text: 'neng', selectionStart: 4, selectionEnd: 4 })
    }, () => cdp().send('Input.insertText', { text: '能' }), ['First words', 'Next 能']],
    ['the caret is inside the words typed since', () => userEvent.keyboard('abcd{ArrowLeft}{ArrowLeft}'), () => userEvent.keyboard('X'), ['First words', 'abXcd']],
  ] as const)('a rejected send goes back without disturbing the live edit: %s', async (_case, during, after, expected) => {
    withDraftAccount()
    await mountChat()
    const current = store!
    await workingComposer(current)
    const editor = page.getByTestId('prompt-editor')
    const send = rejectingSend(current)
    await editor.fill('First words')
    await userEvent.keyboard('{Enter}')
    await until('the send is on its way', send.leaving)
    await during()
    send.reject()
    await send.returned()
    await new Promise(resolve => setTimeout(resolve, 300))
    await after()
    await until('the words are back', () => lines(editor).length === 2)
    await frames(2)
    expect({ lines: lines(editor), saved: read() }).toEqual({ lines: [...expected], saved: expected.join('\n') })
  })

  // A picture whose folder placement is still running when the send leaves.
  async function pastePicture(editor: EditorLocator) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 4
    const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([png], 'shot.png', { type: 'image/png' }))
    const before = editor.element().querySelectorAll('[data-inline-image-id]').length
    editor.element().dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    await until('the picture is in the composer', () => editor.element().querySelectorAll('[data-inline-image-id]').length === before + 1)
  }
  function holdPlacement() {
    held.placement = true
    onTestFinished(() => { held.placement = false })
  }

  it.each(['pane open', 'pane closed'] as const)('a rejected send with a picture, more pasted and typed meanwhile: %s', async change => {
    withDraftAccount()
    holdPlacement()
    await mountChat()
    const current = store!
    await workingComposer(current)
    const editor = page.getByTestId('prompt-editor')
    const send = rejectingSend(current)
    await editor.click()
    await pastePicture(editor)
    await userEvent.keyboard('First message')
    await userEvent.keyboard('{Enter}')
    await until('the send is on its way', send.leaving)
    await pastePicture(editor)
    await userEvent.keyboard('Next words')
    if (change === 'pane closed') closeChat()
    send.reject()
    await send.returned()
    if (change === 'pane closed') {
      // The pictures were held only by the closed composer: the words come back, in front of the words typed since, alone.
      // Until the pane opens again the saved words still mark where the later picture was; the composer drops the mark.
      await frames(2)
      expect(read()).toMatch(/^First message\n!\[image\]\(gugu-attachment:[^)]+\) Next words$/)
      await mountChat()
      await until('the words are back in their slot', () => lines(editor).length === 2)
      await frames(2)
      expect({ lines: lines(editor).map(line => line?.trim()), pictures: editor.element().querySelectorAll('[data-inline-image-id]').length, saved: read() })
        .toEqual({ lines: ['First message', 'Next words'], pictures: 0, saved: 'First message\n Next words' })
      // Sent again, the words go without pictures.
      const again = vi.spyOn(store!, 'submitPrompt').mockImplementationOnce(async (_text, _files, _id, _notes, _insert, accepted) => { accepted?.() })
      await editor.click()
      await userEvent.keyboard('{Enter}')
      await until('the words went again', () => again.mock.calls.length === 1)
      expect(again.mock.calls[0]![0]).not.toMatch(/gugu-attachment|\]\(/)
      return
    }
    await until('both drafts are in the composer', () => lines(editor).length === 2)
    await frames(2)
    const words = current.draftText.replace(/!\[image\]\(gugu-attachment:[^)]+\)\s*/g, '[img]').split('\n')
    expect({ words, pictures: editor.element().querySelectorAll('[data-inline-image-id]').length })
      .toEqual({ words: ['[img]First message', '[img]Next words'], pictures: 2 })
  })
})

describe('one task draft across remounts and writers', () => {
  const id = 'editor-focus', remote = 'draft-device'
  const editor = () => page.getByTestId('prompt-editor')
  const check = (text: string, device: string | null = null) => {
    expect([editor().element().textContent, store!.draftText, readNativeOfflineDraft(device, id)]).toEqual([text, text, text])
    if (device) expect(readNativeOfflineDraft(null, id)).toBe('')
  }
  function account() {
    withDraftAccount()
    onTestFinished(() => {
      closeChat()
      writeNativeOfflineDraft(remote, id, '')
      machineRegistry.forgetMachine(remote)
    })
  }

  it.each(['account', 'device', 'device after sync', 'cleared', 'no edit'])('keeps edits made before binding over an earlier draft: %s', async late => {
    account()
    const own = sessionInputs()
    const project = late === 'account' ? 'project' : 'restoring-project'
    const device = late === 'account' ? null : remote
    writeNativeOfflineDraft(device, id, 'saved earlier')
    if (!device) Object.assign(own, { accountId: null, valid: () => false })
    await mountChat(project, false)
    expect(store!.draftText).toBe('')
    if (late !== 'no edit') {
      await editor().click()
      await userEvent.keyboard('typed now')
      if (late === 'cleared') await editor().fill('')
      expect(store!.hasPendingDraft).toBe(true)
      if (late === 'device after sync') {
        const live = store! as unknown as { _applyDraftSnapshot(value: { rev: number; text: string }, kind: 'update'): void }
        runInAction(() => live._applyDraftSnapshot({ rev: 100, text: 'typed now' }, 'update'))
        expect(store!.hasPendingDraft).toBe(false)
      }
    }
    if (device) machineRegistry.absorb(device, { conversationId: id, projectId: project })
    else {
      Object.assign(own, { accountId: 'composer-draft-test', valid: () => true })
      flushSync(() => changed())
    }
    await frames(2)
    const expected = late === 'cleared' ? '' : late === 'no edit' ? 'saved earlier' : 'typed now'
    check(expected, device)
    closeChat()
    await mountChat(project)
    await frames(2)
    check(expected, device)
  })

  it.each(['reopened', 'remounted', 'edited', 'rewritten', 'owner corrected', 'owner late', 'owner after remount', 'owner after remount edited', 'closed', 'hidden', 'late seed'])(
    'projects the accepted version before and after reopening: %s', async action => {
      account()
      const device = action.startsWith('owner') ? remote : null
      await mountChat(action === 'owner late' ? 'restoring-project' : 'project')
      const first = store!
      await workingComposer(first)
      let finish: (() => void) | undefined
      const send = vi.spyOn(first, 'submitPrompt').mockImplementationOnce((_text, _files, _id, _notes, _insert, accepted) =>
        new Promise<void>(resolve => { finish = () => { accepted?.(); resolve() } }))
      await editor().fill('first')
      await userEvent.keyboard('{Enter}')
      await until('waiting for outbox acceptance', () => !!finish)
      if (device) {
        if (action.startsWith('owner after remount')) {
          closeChat()
          await mountChat()
          // The sent words left with the send: a new store finds an empty slot.
          await frames(2)
          check('')
          machineRegistry.absorb(device, { conversationId: id, projectId: 'project' })
          expect(machineRegistry.sessionOwner(id, 'project')).toBeNull()
        }
        machineRegistry.absorb(device, { sessionId: id, projectId: 'project' })
        await frames(2)
        check('', device)
        if (action === 'owner after remount edited') {
          await editor().fill('')
          await editor().fill('first')
        }
      } else if (action === 'remounted') {
        flushSync(() => root!.render(null))
        flushSync(() => renderChat(true))
        await until('the new editor is up', () => !!editor().query())
        check('')
      } else if (action === 'hidden') flushSync(() => renderChat(false))
      else if (action !== 'late seed') {
        closeChat()
        if (action !== 'closed') {
          await mountChat()
          await frames(2)
          check('')
          if (action === 'edited' || action === 'rewritten') await editor().fill('second')
          if (action === 'rewritten') await editor().fill('first')
        }
      }
      finish!()
      await send.mock.results[0]!.value
      if (action === 'closed') await mountChat()
      if (action === 'late seed') {
        closeChat()
        await mountChat()
        const live = store! as unknown as { _applyDraftSnapshot(value: { rev: number; text: string }, kind: 'seed' | 'update'): void }
        runInAction(() => live._applyDraftSnapshot({ rev: 10, text: 'first' }, 'seed'))
      }
      const expected = action === 'edited' ? 'second' : action === 'rewritten' || action === 'owner after remount edited' ? 'first' : ''
      await frames(2)
      check(expected, device)
      flushSync(() => renderChat(false))
      flushSync(() => renderChat(true))
      await frames(2)
      check(expected, device)
      closeChat()
      await mountChat()
      await frames(2)
      check(expected, device)
      if (action === 'late seed') {
        const live = store! as unknown as { _applyDraftSnapshot(value: { rev: number; text: string }): void }
        runInAction(() => live._applyDraftSnapshot({ rev: 11, text: 'another host draft' }))
        await frames(2)
        check('another host draft')
      }
    })

  it.each(['', 'first edited', 'first'])('projects an offline writer without re-appending on return (%j)', async text => {
    account()
    machineRegistry.register(remote, [id])
    await mountChat()
    await editor().fill('first')
    flushSync(() => renderChat(false))
    writeNativeOfflineDraft(remote, id, text)
    flushSync(() => renderChat(true))
    await frames(2)
    check(text, remote)
  })
})
