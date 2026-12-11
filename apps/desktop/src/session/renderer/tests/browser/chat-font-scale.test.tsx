import { act, useRef } from 'react'
import { page } from 'vitest/browser'
import type { ChatListRowItem, MessageListRowProps } from '@/components/chat/MessageList'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import { afterEach, expect, it, vi } from 'vitest'
import { scaledChatTextPx, scaledTextPx } from '@/mobile/textScale'
import { readStoredPreferences, writeStoredPreferences, DEVICE_PREFERENCES_FACTORY, CHAT_FONT_SIZES } from '../../../../../shared/device-preferences'

afterEach(() => { delete window.__guguFontScale })
const desktopSizes = [14, 16, 18, 20, 24]
const phoneSizes = [13, 15, 17, 19, 23]

it('preserves the desktop tiers and applies the phone tiers before the system scale and role caps', () => {
  for (const [index, size] of CHAT_FONT_SIZES.entries()) {
    expect(scaledChatTextPx(16, size, false)).toBe(desktopSizes[index])
    expect(scaledChatTextPx(24, size, false)).toBe(24 * desktopSizes[index] / 16)
    for (const system of [0.85, 1, 1.5, 2, 3]) {
      window.__guguFontScale = system
      const body = Math.min(2, Math.max(0.85, system * (phoneSizes[index] / 15)))
      expect(scaledChatTextPx(15, size, true)).toBe(15 * body)
      expect(scaledChatTextPx(24, size, true)).toBe(24 * Math.min(1.25, 1 + (body - 1) / 2))
      if (size === 'standard') for (const px of [12, 14, 15, 16, 20, 24]) expect(scaledChatTextPx(px, size, true)).toBe(scaledTextPx(px))
    }
  }
})
it('stores the choices through the appearance store rules and ignores invalid values', () => {
  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
  expect(readStoredPreferences(storage)).toMatchObject({ chatFontSize: 'standard', messageDensity: 'standard' })
  const next = { ...DEVICE_PREFERENCES_FACTORY, chatFontSize: 'larger' as const, messageDensity: 'compact' as const }
  writeStoredPreferences(storage, next, DEVICE_PREFERENCES_FACTORY)
  expect(readStoredPreferences(storage)).toEqual(next)
  data.set('gugu.chat-font-size', 'not-a-size')
  data.set('gugu.message-density', 'not-a-density')
  expect(readStoredPreferences(storage)).toMatchObject({ chatFontSize: 'standard', messageDensity: 'standard' })
})


vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
it('keeps standard IM typography inherited and removes explicit overrides when restored', async () => {
  const { createReactHarness, renderWithAppProviders } = await import('../../../../../../../tests/support/testHarness')
  await import('@renderer/lib/stores/app-state')
  const { MessageList } = await import('@/components/chat/MessageList')
  const { writeDevicePreferences } = await import('@/lib/devicePreferences')
  const harness = createReactHarness()
  harness.container.style.cssText = 'height:500px;--font-prose:20px;--lh-prose:30px;--font-body:16px;--lh-body:24px;--font-caption:14px;--lh-caption:21px'
  function Conversation() {
    const listRef = useRef<import('@/lib/flowList').FlowListHandle | null>(null)
    return <MessageList rows={[]} rowProps={{ rows: [], messages: [], mobile: false, memberProfiles: {} } as never} resetKey="font-inheritance" listRef={listRef} followTail />
  }
  const properties = ['--font-prose', '--lh-prose', '--font-body', '--lh-body', '--font-caption', '--lh-caption']
  try {
    writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' })
    await renderWithAppProviders(harness, <Conversation />)
    const frame = harness.container.querySelector<HTMLElement>('[data-message-avatars]')!.parentElement!
    const standard = () => {
      for (const key of properties) expect(frame.style.getPropertyValue(key)).toBe('')
      expect(frame.style.getPropertyValue('--message-density-padding')).toBe('')
      expect(getComputedStyle(frame).getPropertyValue('--font-prose')).toBe('20px')
      expect(getComputedStyle(frame).getPropertyValue('--font-caption')).toBe('14px')
    }
    standard()
    await act(async () => writeDevicePreferences({ chatFontSize: 'largest', messageDensity: 'loose' }))
    expect(frame.style.getPropertyValue('--font-prose')).toBe('24px')
    expect(frame.style.getPropertyValue('--message-density-padding')).toBe('4px')
    await act(async () => writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' }))
    standard()
  } finally {
    harness.cleanup()
    writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' })
  }
})

it.each([false, true])('renders all five IM bubble font sizes, phone=%s', async mobile => {
  await page.viewport(mobile ? 390 : 1280, 844)
  document.documentElement.style.setProperty('--text-scale', '1')
  const { createReactHarness, message, renderWithAppProviders } = await import('../../../../../../../tests/support/testHarness')
  await import('@renderer/lib/stores/app-state')
  const { MessageList } = await import('@/components/chat/MessageList')
  const { writeDevicePreferences } = await import('@/lib/devicePreferences')
  const harness = createReactHarness()
  const entry = message({ id: 'type-roles', seq: 1, sender_user_id: 'peer', content: 'The real message bubble.' })
  const rows: ChatListRowItem[] = [{ type: 'message', message: entry }]
  const noop = () => {}
  const rowProps: MessageListRowProps = {
    rows, messages: [entry], mobile, memberReadSeqs: {}, deliveryWaits: new Map(),
    recipientFacts: { agentIds: new Set(), wakes: new Map() }, memberProfiles: {}, isGroupChat: true,
    onReaction: noop, onQuote: noop, onForward: noop, onDelete: noop, onVisible: noop, selectMode: false,
    selectedIds: new Set(), onToggleSelect: noop, onEnterSelectMode: noop, flashMessageId: null,
    readReceiptHandle: undefined, memberProfileOpener: undefined, onOpenTopic: undefined, topicAnchors: undefined,
    onOpenTopicAnchor: undefined, agentFloodNoticeMessageId: undefined, onAgentFloodUndone: undefined, onOpenFile: undefined, onMentionMember: undefined,
  }
  try {
    writeDevicePreferences({ chatFontSize: 'standard' })
    await renderWithAppProviders(harness, <div style={{ height: 500, display: 'flex', flexDirection: 'column' }}>
      <MessageList rows={rows} rowProps={rowProps} resetKey="font-sizes" />
    </div>)
    const bubble = () => harness.container.querySelector('[data-msg-id="type-roles"] .gg-md')
    await until('real message markdown is rendered', () => !!bubble())
    const expectedSizes = mobile ? phoneSizes : desktopSizes
    for (const [index, chatFontSize] of CHAT_FONT_SIZES.entries()) {
      await act(async () => writeDevicePreferences({ chatFontSize }))
      expect(getComputedStyle(bubble()!).fontSize).toBe(`${expectedSizes[index]}px`)
    }
  } finally {
    harness.cleanup()
    document.documentElement.style.removeProperty('--text-scale')
    writeDevicePreferences({ chatFontSize: 'standard' })
  }
})
