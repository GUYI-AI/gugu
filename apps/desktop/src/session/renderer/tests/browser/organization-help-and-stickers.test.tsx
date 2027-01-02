import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerSettingsCatalog'
import { UI_EVENTS } from '@/lib/uiEvents'
import '@/styles/tokens.css'
import '@renderer/index.css'

/** What an edition adds for its organization's members: rows on the help page, a tab of stickers in the picker, words in
 * the empty message box and lines on the about page. */
const own = vi.hoisted(() => ({
  open: vi.fn(), rows: [] as { id: string; title: string; value?: string; open?: () => void }[],
  read: vi.fn(async () => new File(['x'], 'sticker.png', { type: 'image/png' })), given: true, hint: null as string | null,
}))
vi.mock('@gugu/edition/renderer', async original => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>()
  return { edition: { ...edition, settings: { ...edition.settings, useHelpRows: () => own.rows, AboutExtra: () => <p>North makes microscopes</p> },
    chat: { useComposerHint: () => own.hint, useStickers: () => own.given ? { label: 'North', icon: <b>N</b>, items: [{ id: 's', name: 'Got it', thumbnail: '' }], read: own.read } : null } } }
})
const { HelpSection } = await import('@/components/settings/HelpSection')
const { default: ComposerExpressionPicker } = await import('@/components/chat/ComposerExpressionPicker')
const { Popover } = await import('@/components/ui/Popover')
const { AboutSection } = await import('@/components/settings/AboutSection')
const { SettingsNav } = await import('@/components/settings/SettingsNav')
const { ChatMessageComposer } = await import('@/components/chat/ChatMessageComposer')

let harness: ReturnType<typeof createReactHarness>
beforeEach(async () => { await page.viewport(810, 650); harness = createReactHarness(); own.rows = []; own.given = true; own.hint = null; vi.clearAllMocks() })
afterEach(() => harness.cleanup())

it('lists the organization’s help after its own, a link that opens and words to read', async () => {
  own.rows = [{ id: 'company', title: 'Company help', open: own.open }, { id: 'support', title: 'Contact support', value: 'Front desk' }]
  await renderWithAppProviders(harness, <HelpSection />)
  await userEvent.click(page.getByText('Company help'))
  expect(own.open).toHaveBeenCalledOnce()
  await expect.element(page.getByTestId('help-support')).toHaveTextContent('Contact supportFront desk')
  expect(page.getByTestId('help-support').element().closest('button')).toBeNull()
})

const picker = (send?: (read: (signal: AbortSignal) => Promise<File>) => Promise<boolean>, onClose = () => {}) => <Popover.Root open modal={false}><Popover.Trigger style={{ margin: 90 }}>open</Popover.Trigger>
  <ComposerExpressionPicker accountId="own-stickers" mobile={false} onClose={onClose} onEmoji={() => {}} onPackSticker={send} /></Popover.Root>

it('sends one of the organization’s stickers as a file, and leaves the tab when they are taken away', async () => {
  const sent: File[] = [], send = vi.fn(async (read: (signal: AbortSignal) => Promise<File>) => { sent.push(await read(new AbortController().signal)); return true })
  await renderWithAppProviders(harness, picker(send))
  await userEvent.click(page.getByRole('tab', { name: 'North', exact: true }))
  await userEvent.click(page.getByRole('button', { name: /Got it/ }))
  await expect.element(page.getByRole('tab', { name: 'North', exact: true })).toBeVisible()
  expect(send).toHaveBeenCalledOnce()
  expect(sent[0]!.name).toBe('sticker.png')
  own.given = false
  await renderWithAppProviders(harness, picker(send))
  await expect.element(page.getByRole('tab', { name: 'Emoji', exact: true })).toHaveAttribute('aria-selected', 'true')
})

it('offers them only where a sticker can be sent', async () => {
  await renderWithAppProviders(harness, picker())
  await expect.element(page.getByRole('tab', { name: 'Emoji', exact: true })).toBeVisible()
  expect(page.getByRole('tab', { name: 'North', exact: true }).elements()).toHaveLength(0)
})

it('says the organization’s words in the empty message box, and its own without them', async () => {
  const composer = (chatId: string) => <ChatMessageComposer chatId={chatId} currentUserId="owner" onSend={vi.fn(async () => {})} isGroupChat />
  own.hint = 'Ask anyone at North'
  await renderWithAppProviders(harness, composer('hinted'))
  await expect.element(page.getByText('Ask anyone at North')).toBeVisible()
  own.hint = null
  await renderWithAppProviders(harness, composer('plain'))
  await expect.poll(() => page.getByText('Ask anyone at North').elements().length).toBe(0)
})

it('ends the about page with what the organization adds', async () => {
  await renderWithAppProviders(harness, <AboutSection />)
  await expect.element(page.getByText('North makes microscopes')).toBeVisible()
})

it('opens the help page on the phone when the organization has rows there, and feedback when it has none', async () => {
  await page.viewport(390, 844)
  const select = vi.fn(), feedback = vi.fn()
  window.addEventListener(UI_EVENTS.sessionpageOpenFeedback, feedback)
  const nav = () => <SettingsNav mobile activeSection="account" sections={['account', 'help']} user={null} onSelect={select} onBack={() => {}} />
  try {
    await renderWithAppProviders(harness, nav())
    await userEvent.click(page.getByTestId('settings-nav-help'))
    expect(feedback).toHaveBeenCalledOnce()
    expect(select).not.toHaveBeenCalled()
    own.rows = [{ id: 'company', title: 'Company help', open: own.open }]
    await renderWithAppProviders(harness, nav())
    await userEvent.click(page.getByTestId('settings-nav-help'))
    expect(select).toHaveBeenCalledWith('help')
    expect(feedback).toHaveBeenCalledOnce()
  } finally { window.removeEventListener(UI_EVENTS.sessionpageOpenFeedback, feedback) }
})
