import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatComposer, MessageProvider, type CommandItem } from '@gugu/session-ui/react/components'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { UI_EVENTS } from '@/lib/uiEvents'
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'

const library = vi.hoisted(() => ({ value: [] as { id: string; title: string; prompt: string }[], overrides: {} }))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({ usePromptLibrary: () => library }))

let root: Root
let host: HTMLDivElement
const onSend = vi.fn(async (_text: string) => {})
const openSettings = vi.fn((event: Event) => (event as CustomEvent<{ section: string }>).detail.section)
const menu = () => document.querySelector<HTMLElement>('[data-slot="composer-menu"][role="listbox"]')
const selected = () => menu()?.querySelector('[aria-selected="true"]') ?? null
const manage = () => menu()?.querySelector<HTMLElement>('[aria-label="Manage my prompts"]') ?? null
const draft = () => page.getByTestId('chat-composer').element().textContent

async function type(prompts: string[], text: string, width = 1100) {
  await page.viewport(width, 740)
  library.value = prompts.map((title) => ({ id: title, title, prompt: `Text of ${title}` }))
  root.render(<LocalizationProvider><ChatMessageComposer onSend={onSend} isGroupChat /></LocalizationProvider>)
  await page.getByTestId('chat-composer').click()
  await userEvent.keyboard(text)
}

beforeEach(() => {
  registerSessionLocaleResources()
  setLocalePreference('en-US')
  onSend.mockClear()
  openSettings.mockClear()
  window.addEventListener(UI_EVENTS.openSettings, openSettings)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  window.removeEventListener(UI_EVENTS.openSettings, openSettings)
  root.unmount()
  host.remove()
})

it('the / menu opens on its first prompt, and Enter takes it', async () => {
  await type(['Review', 'Summary'], '/')
  await until('the first prompt is selected', () => selected()?.textContent?.includes('Review') === true)
  await userEvent.keyboard('{Enter}')
  await until('the prompt is in the words', () => draft()?.includes('Text of Review') === true)
  expect(onSend).not.toHaveBeenCalled()
})

it('ArrowDown moves on from the first prompt; Escape closes the menu and Enter then sends what was typed', async () => {
  await type(['Review', 'Summary'], '/')
  await until('the first prompt is selected', () => selected()?.textContent?.includes('Review') === true)
  await userEvent.keyboard('{ArrowDown}')
  await until('the second is selected', () => selected()?.textContent?.includes('Summary') === true)
  await userEvent.keyboard('{Escape}')
  await until('the menu is closed', () => menu() === null)
  await userEvent.keyboard('{Enter}')
  await until('the words are sent', () => onSend.mock.calls.length === 1)
  expect(onSend.mock.calls[0]![0]).toBe('/')
})

it('the + on the title opens the prompt settings, by the pointer and by the keyboard', async () => {
  await type(['Review'], '/')
  await until('the + is there', () => manage() !== null)
  await userEvent.click(manage()!)
  expect(openSettings).toHaveReturnedWith('prompts')
  await until('the menu is closed', () => menu() === null)
  expect(draft()).toBe('')
  await userEvent.keyboard('/')
  await until('the first prompt is selected', () => selected()?.textContent?.includes('Review') === true)
  await userEvent.keyboard('{ArrowUp}')
  await until('the + is selected', () => selected() === manage())
  await userEvent.keyboard('{Enter}')
  expect(openSettings).toHaveBeenCalledTimes(2)
})

it('with no prompt yet the title and its + are still there, and Enter sends what was typed', async () => {
  await type([], 'this or that /')
  await until('the + is there', () => manage() !== null)
  expect(menu()!.textContent).toContain('My prompts')
  expect(selected()).toBeNull()
  await userEvent.keyboard('{Enter}')
  await until('the words are sent', () => onSend.mock.calls.length === 1)
  expect(openSettings).not.toHaveBeenCalled()
})

it('words that match no prompt close the menu, title and all', async () => {
  await type(['Review'], '/')
  await until('the menu is open', () => menu() !== null)
  await userEvent.keyboard('zzz')
  await until('the menu is closed', () => menu() === null)
})

it('on a phone nothing is selected: Enter is a new line there', async () => {
  await type(['Review'], '/', 390)
  await until('the menu is open', () => menu() !== null)
  expect(selected()).toBeNull()
})

it('a command typed in full is sent as typed; one typed in part is filled in first', async () => {
  const commands = ['compact', 'review'].map((name): CommandItem => ({ id: name, name, token: `/${name}`, behavior: 'insert' }))
  const send = vi.fn()
  root.render(<MessageProvider locale='en-US' translate={translateSessionMessage}><ChatComposer canSubmit onSubmit={send}
    queryCommands={async (query) => commands.filter(({ name }) => name.startsWith(query))} /></MessageProvider>)
  await page.getByTestId('prompt-editor').click()
  await userEvent.keyboard('/compact')
  await until('the command is selected', () => selected()?.textContent?.includes('/compact') === true)
  await userEvent.keyboard('{Enter}')
  await until('the command is sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0]![0]).toBe('/compact')
  await userEvent.keyboard('/rev')
  await until('the command is selected', () => selected()?.textContent?.includes('/review') === true)
  await userEvent.keyboard('{Enter}')
  await until('the command is filled in', () => document.querySelector('[data-slash-command-id="review"]') !== null)
  expect(send).toHaveBeenCalledTimes(1)
})

it('a command found only by its description is not selected: Enter sends what was typed', async () => {
  const send = vi.fn()
  const item: CommandItem = { id: 'reset', name: 'reset', token: '/reset', description: 'Clear the approvals', behavior: 'insert' }
  root.render(<MessageProvider locale='en-US' translate={translateSessionMessage}><ChatComposer canSubmit onSubmit={send} queryCommands={async () => [item]} /></MessageProvider>)
  await page.getByTestId('prompt-editor').click()
  await userEvent.keyboard('/clear')
  await until('the command is offered', () => menu()?.textContent?.includes('/reset') === true)
  expect(selected()).toBeNull()
  await userEvent.keyboard('{Enter}')
  await until('the words are sent', () => send.mock.calls.length === 1)
  expect(send.mock.calls[0]![0]).toBe('/clear')
})
