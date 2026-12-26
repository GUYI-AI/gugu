import { act } from 'react'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { PASTED_TEXT_AS_FILE_MIN_CHARS } from '@gugu/session-ui/react/components'
import { pasteText } from '../../../../../../../tests/support/composerEditor'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import type { OpenedFiles } from '@gugu/core/cloud/devices'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import '@/i18n'
import { publishRendererSession } from '@/lib/sessionPublication'
import { chatService } from '@/lib/chat'
import { registerImageViewerHost, type ImageViewerItem } from '@/lib/imageViewer'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { retainDeviceSessions, updateDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@/components/assistant-ui/session-transcript-view.aui', () => ({
  SessionTranscriptView: ({ composerContent }: { composerContent: import('react').ReactNode }) => <div>{composerContent}</div>,
}))

// 附件放进 agent 私聊的文件夹(P3):`place` 是那一步,放好交回这一轮带的文件。
const { place, sendFailure } = vi.hoisted(() => ({ place: vi.fn(), sendFailure: vi.fn() }))
vi.mock('@/lib/notices', async original => {
  const actual = await original<typeof import('@/lib/notices')>()
  return { ...actual, notify: (notice: import('@/lib/notices').Notice) => { sendFailure(notice); return actual.notify(notice) } }
})
vi.mock('@/components/session-watch/sessionpage-rpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/session-watch/sessionpage-rpc')>(),
  SessionpageRpcError: class extends Error {},
  fetchSessionOptions: vi.fn(() => new Promise(() => {})),
  setSessionOption: vi.fn(),
  fetchBackgroundTasks: vi.fn(async () => []),
}))
vi.mock('@/lib/attachmentsEndpoint', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/attachmentsEndpoint')>(),
  placeFolderFile: (file: File, to: unknown) => place(file, to),
}))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null }) }))
const placed = (file: File) => ({ itemId: crypto.randomUUID(), name: file.name })
/** The names of the files a sent turn links after its words (`fileLinkLines`). */
const sentNames = (call: unknown[] | undefined) => readFileLinkLines(String(call?.[0] ?? '')).files.map((file) => file.name)

let harness: ReturnType<typeof createReactHarness> | null = null
let release = () => {}
let failUpload = false
beforeEach(async () => {
  await page.viewport(390, 844)
  // 放附件要一个私聊(P3):登录的人与这个 agent 的那一条。
  publishRendererSession('SIGNED_IN', { user: { id: 'owner' } } as never)
  vi.spyOn(chatService, 'getOrCreateDM').mockResolvedValue('dm')
  failUpload = false
  sendFailure.mockClear()
  const gate = new Promise<void>((resolve) => { release = resolve })
  place.mockReset().mockImplementation(async (file: File) => {
    await gate
    if (failUpload) throw new Error("Upload refused")
    return placed(file)
  })
})
afterEach(async () => {
  release()
  await Promise.resolve()
  harness?.cleanup()
  harness = null
  document.body.replaceChildren()
})

async function show(onBeforeSend?: () => void, opensFiles?: OpenedFiles) {
  const onSend = vi.fn(async (_text: string, _annotations?: unknown[]) => {})
  harness = createReactHarness()
  await renderWithAppProviders(harness, <SessionConversation timeline={emptyAgentWatchTimeline()} deviceId="device" sessionId="task" agentName="Test agent" agentUserId="agent" sessionRuntime="acp"
    respondingItemId={null} onRespond={vi.fn()} onSend={onSend} onBeforeSend={onBeforeSend} opensFiles={opensFiles} pendingSends={[]} sending={false}
    agentWorking={false} onStop={() => {}} stopping={false} onLoadOlder={async () => {}} />)
  return onSend
}

const picker = () => document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!
const status = () => document.querySelector<HTMLElement>('[data-slot="composer-attachment-status"]')
const send = () => act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="${translateSessionMessage('composer.sendMessage')}"]`)!.click() })
async function pick(source: string | File) {
  await act(async () => {
    const files = new DataTransfer()
    files.items.add(typeof source === 'string' ? new File(['attachment'], source, { type: 'application/octet-stream' }) : source)
    picker().files = files.files
    picker().dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it('sends an edited image in the original draft slot at once, with its neighbor, ❌ waiting for either upload', async () => {
  const original = new File(['original'], 'first.png', { type: 'image/png' })
  const neighbor = new File(['neighbor'], 'second.png', { type: 'image/png' })
  const edited = new File(['edited'], 'first-annotated.png', { type: 'image/png' })
  const late = Promise.withResolvers<void>()
  const current = Promise.withResolvers<void>()
  place.mockImplementation(async (file: File) => {
    if (file === original) await late.promise
    if (file === edited) await current.promise
    return placed(file)
  })
  const open = vi.fn<(item: ImageViewerItem) => void>()
  const unregister = registerImageViewerHost(({ items, index }) => open(items[index]!))
  const chips = () => [...document.querySelectorAll<HTMLElement>('[data-slot="composer-attachment"]')]
  try {
    const onSend = await show()
    await pick(original)
    await pick(neighbor)
    await until('original upload pending and both images ready to preview', () => place.mock.calls.length === 2 && chips().length === 2 && chips().every(chip => chip.dataset.viewable))
    await page.elementLocator(chips()[0]!).click()
    const image = open.mock.lastCall?.[0]
    expect(image?.alt).toBe(original.name)
    const originalChip = chips()[0]
    await act(async () => { await image!.replace!(edited, '') })
    await until('edited upload started', () => place.mock.calls.length === 3)
    expect(chips().map(chip => chip.title.split(',')[0])).toEqual([edited.name, neighbor.name])
    expect(chips()[0]).toBe(originalChip)
    await send()
    await until('the edited file and its neighbor were sent', () => onSend.mock.calls.length === 1)
    expect(sentNames(onSend.mock.calls[0])).toEqual([edited.name, neighbor.name])
    await act(async () => { late.resolve(); current.resolve() })
    expect(place.mock.calls.map(([file]) => file)).toEqual([original, neighbor, edited])
    expect(status()).toBeNull()
  } finally {
    unregister()
    late.resolve()
    current.resolve()
  }
})

it('a file still going in goes with the send at once: no waiting caption, its chip leaves, the next one is not sent', async () => {
  const onSend = await show()
  await until('real phone file picker mounted', () => !!picker())
  await pick('first.bin')
  await until('placement is running', () => place.mock.calls.length === 1)
  await send()
  await until('sent without waiting for the upload', () => onSend.mock.calls.length === 1)
  expect(status()).toBeNull()
  expect(sentNames(onSend.mock.calls[0])).toEqual(['first.bin'])
  await until('sent files cleared from the composer', () => !document.querySelector('[data-slot="composer-attachment"]'))
  await act(async () => { release() })
  await pick('second.bin')
  const second = () => [...document.querySelectorAll<HTMLElement>('[data-slot="composer-attachment"]')].find((chip) => chip.textContent?.includes('second.bin'))
  await until('next attachment available', () => !!second())
  await act(async () => { second()!.querySelector<HTMLButtonElement>('button')!.click() })
  await until('the new attachment can still be cancelled', () => !second())
  expect(onSend).toHaveBeenCalledTimes(1)
})

it('a file that did not go in keeps the turn here: Send is disabled and Retry shows once', async () => {
  const onSend = await show()
  await until('file picker mounted', () => !!picker())
  await pick('refused.bin')
  failUpload = true
  await act(async () => { release() })
  await until('failed file remains available for retry', () => !!document.querySelector('[data-slot="composer-attachment"][data-state="error"]'))
  expect(document.querySelector<HTMLButtonElement>(`button[aria-label="${translateSessionMessage('composer.sendMessage')}"]`)!.disabled).toBe(true)
  await send()
  expect(onSend).not.toHaveBeenCalled()
  const retries = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="composer-attachments"] button')]
    .filter(button => button.textContent === translateSessionMessage('composer.retryAttachment') && button.offsetParent)
  expect(retries.map(button => !!button.closest('[data-slot="composer-attachment-error"]'))).toEqual([true])
})

it('sends plain text once without an attachment hint or upload', async () => {
  const onSend = await show()
  await act(async () => { await page.getByTestId('prompt-editor').fill('plain text') })
  await send()
  await until('plain input sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]![0]).toBe('plain text')
  expect(place).not.toHaveBeenCalled()
  expect(status()).toBeNull()
})

it('retains the full draft and pending attachment when the old host cannot hand off queued input', async () => {
  const validate = vi.fn(() => { throw new Error('Please update the task host') })
  const onSend = await show(validate)
  await act(async () => { await page.getByTestId('prompt-editor').fill('Keep this entire draft') })
  await pick('keep-pending.bin')
  await until('attachment upload is pending', () => place.mock.calls.length === 1)
  await send()
  expect(validate).toHaveBeenCalledTimes(1)
  expect(onSend).not.toHaveBeenCalled()
  expect(document.querySelector('[data-testid="prompt-editor"]')?.textContent).toBe('Keep this entire draft')
  expect(document.querySelector('[data-slot="composer-attachment"]')?.textContent).toContain('keep-pending.bin')
  expect(status()).toBeNull()
  expect(sendFailure).toHaveBeenCalledWith(expect.objectContaining({ key: expect.stringContaining('message-failure:'), description: 'Please update the task host' }))
})

it('to an agent that opens no file, a long paste goes as words', async () => {
  const onSend = await show(undefined, 'none')
  const long = 'x'.repeat(PASTED_TEXT_AS_FILE_MIN_CHARS + 1)
  await act(async () => pasteText(page.getByTestId('prompt-editor').element(), long))
  await until('the words are in the box', () => document.querySelector('[data-testid="prompt-editor"]')?.textContent === long)
  expect(document.querySelector('[data-slot="composer-attachment"]')).toBeNull()
  await send()
  await until('they went', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]![0]).toBe(long)
})

it('to an agent that opens text only, a picture stays in the box unsent, and a text file goes', async () => {
  const onSend = await show(undefined, 'text')
  await pick(new File(['picture'], 'photo.png', { type: 'image/png' }))
  await until('the picture is in the box', () => !!document.querySelector('[data-slot="composer-attachment"]'))
  await send()
  expect(onSend).not.toHaveBeenCalled()
  expect(document.querySelector('[data-slot="composer-attachment"]')).not.toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-slot="composer-attachment"] button[aria-label]')!.click() })
  await until('the picture is gone', () => !document.querySelector('[data-slot="composer-attachment"]'))
  await pick(new File(['a,b'], 'sales.csv', { type: 'text/csv' }))
  await until('the table is in the box', () => !!document.querySelector('[data-slot="composer-attachment"]'))
  await send()
  await until('it went', () => onSend.mock.calls.length === 1)
})

it('an agent born in a group: the composer\'s files go into that group\'s folder, ❌ the agent\'s DM', async () => {
  updateDeviceSessions('device', { cached: false, loading: false, error: null,
    sessions: [{ conversationId: 'task', supported: true, runtime: 'acp', bornInChatId: 'group-1', chatId: 'dm' } as SessionpageSessionSummary] })
  try {
    await show()
    await pick('brief.txt')
    await until('the file is being placed', () => place.mock.calls.length === 1)
    expect(place.mock.calls[0]![1]).toEqual({ chatId: 'group-1', owner: 'owner' })
    expect(chatService.getOrCreateDM).not.toHaveBeenCalled()
  } finally {
    retainDeviceSessions([])
  }
})
