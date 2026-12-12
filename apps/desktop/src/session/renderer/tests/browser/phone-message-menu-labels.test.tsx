/**
 * A phone's long-press message list shows every action label whole. It had a fixed 212px width: at a large system font
 * (English, 1.25) the longer labels, such as "Open in system browser", were cut, and a phone has no hover to show them.
 * It now takes the shared phone menu width (Menu.tsx phoneMenuListWidth): its rows' width, 240 at least, within the screen.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { PhoneMessageMenu } from '@/components/chat/PhoneMessageMenu'
import { messageActionItems } from '@/components/chat/messageActionItems'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))

const initialLocale = getLocaleSnapshot().preference
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  document.documentElement.removeAttribute('data-phone-root')
  document.documentElement.style.removeProperty('--text-scale')
  setLocalePreference(initialLocale)
})

it.each([[376, 1.25], [376, 1], [320, 1.25]])('at %ipx with the system font at %s every action label of the long-press list is whole and the list is on screen', async (width, scale) => {
  await page.viewport(width, 800)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-root', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  const bubble = createRef<HTMLDivElement>()
  await renderWithAppProviders(harness, <>
    <div ref={bubble} style={{ position: 'fixed', left: 8, top: 60, width: 200, height: 40 }}>Short.</div>
    <EveryAction bubble={bubble} />
  </>)
  await until('menu laid out', () => document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')?.style.visibility === '')
  const list = document.querySelector<HTMLElement>('[data-testid="message-action-menu"]')!
  // The list pops in from a smaller scale: measure it once it has landed.
  await until('settled', () => list.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'))
  const labels = [...list.querySelectorAll<HTMLElement>('.gg-menu-item-label')]
  expect(labels.map(label => label.textContent)).toContain('Open in system browser')
  const cut = labels.filter(label => label.scrollWidth > label.clientWidth).map(label => label.textContent)
  expect(cut, 'labels cut short').toEqual([])
  const box = list.getBoundingClientRect()
  expect(box.width, 'at least the shared 240').toBeGreaterThanOrEqual(240)
  expect(box.left, 'on screen').toBeGreaterThanOrEqual(8)
  expect(box.right, 'on screen').toBeLessThanOrEqual(width - 8)
})

const noop = () => {}
/** Every action a message can offer, so the longest English labels are in the list. */
function EveryAction({ bubble }: { bubble: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation('messaging')
  const items = messageActionItems({
    isRetracted: false, content: 'See https://example.com', hasSelection: false,
    onReply: noop, onCopy: noop, onQuoteToComposer: noop, onSelectText: noop, onOpenLink: noop, onOpenLinkSystem: noop, onCopyLink: noop,
    onForward: noop, onOpenTopic: noop, onOpenFile: noop, onDownload: noop, onSaveSticker: noop, onShowInFolder: noop, onEditMessage: noop,
    onForkSession: noop, onSelect: noop, onDelete: noop,
  }, t)
  return <PhoneMessageMenu open bubble={bubble} touchY={80} mine={false} items={items} reactionsDisabled onReact={noop} onClose={noop} />
}
