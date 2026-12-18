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
  expect(lines('mixed')).toEqual(['Planner: instance not running, not delivered', 'Archivist: Recipient is archived. Not delivered.'])
})
