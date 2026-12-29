import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { SupportContext } from '@/features/support/supportContext'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { createNode, createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const support = { serviceId: 'peer-1', chatId: 'chat-1', questions: [], feedback: [] }
const notice = (id: string, payload: string) => message({ id, chat_id: 'chat-1', sender_user_id: 'peer-1', is_mine: false, client_message_id: `support-notice:${id}:${payload}`,
  content: `words\n> ${'导出时一直转圈，'.repeat(5)}…` })
const nothing = () => undefined
let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  harness?.cleanup()
  harness = undefined
  document.documentElement.removeAttribute('data-phone-shell')
  document.documentElement.removeAttribute('data-phone-root')
  delete document.documentElement.dataset.theme
})

it.each([['desktop', 1000], ['phone', 375]] as const)('%s: a notice has an edge, its time and its link end at the same place, and no row is empty', async (shell, width) => {
  await page.viewport(width, 800)
  setLocalePreference('zh-CN')
  document.documentElement.dataset.theme = 'light'
  for (const name of ['data-phone-shell', 'data-phone-root']) if (shell === 'phone') document.documentElement.setAttribute(name, '')
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><SupportContext.Provider value={support}>
    {[notice('n1', 'credits:200:grant'), notice('n2', 'expired:1798000000'), notice('n3', 'credits:5:invite'), notice('n4', 'fixed:1798000000')].map(row =>
      createNode(MessageBubble, { key: row.id, msg: row, memberReadSeqs: {}, onReaction: nothing, onQuote: nothing, onForward: nothing, onDelete: nothing }))}
  </SupportContext.Provider></LocalizationProvider>)
  const [granted, expired, invited, fixed] = [...harness.container.querySelectorAll<HTMLElement>('[data-card-type]')]
  for (const card of [granted!, expired!, invited!]) {
    const time = document.createRange()
    time.selectNodeContents(card.querySelector('.msg-composer-card-time')!)
    expect(Math.abs(time.getBoundingClientRect().right - card.querySelector('button')!.getBoundingClientRect().right)).toBeLessThan(1)
    expect(getComputedStyle(card).borderTopColor).not.toBe('rgba(0, 0, 0, 0)')
  }
  const words = [...fixed!.children].find(part => part.textContent!.includes('导出时'))!
  expect(words.textContent).toContain('…')
  expect(getComputedStyle(words).webkitLineClamp).toBe('none')
  expect(words.scrollHeight).toBeLessThanOrEqual(words.clientHeight)
  expect(granted!.offsetHeight).toBeLessThan(invited!.offsetHeight)
})
