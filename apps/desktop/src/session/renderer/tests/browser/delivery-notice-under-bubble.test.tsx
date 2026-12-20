import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerAgentsCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@renderer/index.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))
const { MessageBubble } = await import('@/components/chat/MessageBubble')

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); document.documentElement.removeAttribute('data-phone-root') })

const agents = ['a1', 'a2', 'a3', 'a4']
const identitiesById = Object.fromEntries(agents.map((id, index) => [id, displayIdentity(id, { type: 'agent', display_name: ['Planner', 'Reviewer', 'Builder', 'Archivist'][index] })]))
const text = 'Please check the build and tell me what failed.'

it.each([['phone', 390], ['desktop', 900]] as const)('%s: who a message missed is written under it, one line per reason, without moving the bubble', async (kind, width) => {
  await page.viewport(width, 800)
  setLocalePreference('en-US')
  const phone = kind === 'phone'
  harness = createReactHarness()
  harness.container.className = 'gugu-skin'
  if (phone) { harness.container.setAttribute('data-phone-shell', ''); harness.container.setAttribute('data-phone-chat-surface', ''); document.documentElement.setAttribute('data-phone-root', '') }
  harness.container.style.cssText = `position:fixed;left:0;top:0;width:${width}px`
  const bubble = (id: string, extra: { undeliveredTo?: string; blocks?: { agent_user_id: string; reason: string }[] } = {}) =>
    <div data-case={id}><MessageBubble msg={message({ id, is_mine: true, sender_user_id: 'me', content: text, delivery_blocks: extra.blocks })} sendState="sent"
      undeliveredTo={extra.undeliveredTo} compactMobile={phone} isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} /></div>
  await renderWithAppProviders(harness, <>
    {bubble('plain')}
    {bubble('three', { undeliveredTo: 'a1,a2,a3' })}
    {bubble('mixed', { undeliveredTo: 'a1', blocks: [{ agent_user_id: 'a4', reason: 'agent_archived' }] })}
  </>, { chat: { identitiesById } })
  const box = (id: string, selector: string) => harness.container.querySelector<HTMLElement>(`[data-case="${id}"] ${selector}`)?.getBoundingClientRect()
  await until('the three bubbles are laid out', () => ['plain', 'three', 'mixed'].every(id => (box(id, '[data-message-bubble]')?.width ?? 0) > 0))
  const plain = box('plain', '[data-message-bubble]')!
  for (const id of ['three', 'mixed']) {
    const drawn = box(id, '[data-message-bubble]')!
    // The notice never sits beside the bubble: same right edge and width as a bubble with no notice.
    expect(drawn.right).toBe(plain.right)
    expect(drawn.width).toBe(plain.width)
    const notice = box(id, '[data-message-delivery-notice]')!
    // Under the bubble, on its side.
    expect(notice.top).toBeGreaterThanOrEqual(drawn.bottom)
    expect(Math.abs(notice.right - drawn.right)).toBeLessThanOrEqual(0.5)
  }
  const lines = (id: string) => [...harness.container.querySelectorAll<HTMLElement>(`[data-case="${id}"] [data-message-delivery-notice] > span`)].map(line => line.textContent)
  // Three agents missed for one reason: one line naming all three.
  expect(lines('three')).toEqual(['Planner, Reviewer, Builder: instance not running, not delivered'])
  expect(lines('mixed')).toEqual(['Planner: instance not running, not delivered', 'Archivist: archived, not delivered'])
})

it('zh-CN: every reason reads "原因、未送达" after the names, joined by a full-width colon', async () => {
  await page.viewport(900, 800)
  setLocalePreference('zh-CN')
  harness = createReactHarness()
  harness.container.className = 'gugu-skin'
  await renderWithAppProviders(harness, <MessageBubble msg={message({ id: 'all', is_mine: true, sender_user_id: 'me', content: text,
    delivery_blocks: [{ agent_user_id: 'a2', reason: 'agent_archived' }, { agent_user_id: 'a3', reason: 'identity_removed' }, { agent_user_id: 'a4', reason: 'refused' }] })}
    sendState="sent" undeliveredTo="a1" isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />, { chat: { identitiesById } })
  const lines = () => [...harness.container.querySelectorAll<HTMLElement>('[data-message-delivery-notice] > span')].map(line => line.textContent)
  await until('the notice is drawn', () => lines().length > 0)
  expect(lines()).toEqual(['Planner：所在实例未运行、未送达', 'Reviewer：已归档、未送达', 'Builder：已移除、未送达', 'Archivist：未送达'])
  setLocalePreference('en-US')
})

// No name to say (an archived or removed agent is the likeliest to have none left): the line is the reason alone, in the
// "reason, not delivered" form the signed copy chose for every reason, with no subject (a cost accepted when it was signed).
it.each([
  ['en-US', ['instance not running, not delivered', 'archived, not delivered', 'removed, not delivered', 'not delivered']],
  ['zh-CN', ['所在实例未运行、未送达', '已归档、未送达', '已移除、未送达', '未送达']],
] as const)('%s: with no name for its agents, each line is the whole reason sentence', async (locale, expected) => {
  await page.viewport(900, 800)
  setLocalePreference(locale)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin'
  await renderWithAppProviders(harness, <MessageBubble msg={message({ id: 'nameless', is_mine: true, sender_user_id: 'me', content: text,
    delivery_blocks: [{ agent_user_id: 'a2', reason: 'agent_archived' }, { agent_user_id: 'a3', reason: 'identity_removed' }, { agent_user_id: 'a4', reason: 'refused' }] })}
    sendState="sent" undeliveredTo="a1" isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />, { chat: { identitiesById: {} } })
  const lines = () => [...harness.container.querySelectorAll<HTMLElement>('[data-message-delivery-notice] > span')].map(line => line.textContent)
  await until('the notice is drawn', () => lines().length > 0)
  expect(lines()).toEqual([...expected])
  setLocalePreference('en-US')
})
