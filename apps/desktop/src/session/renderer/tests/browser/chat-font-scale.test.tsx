import { act, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { scaledChatTextPx, scaledTextPx } from '@/mobile/textScale'
import { readStoredPreferences, writeStoredPreferences, DEVICE_PREFERENCES_FACTORY, CHAT_FONT_SIZES } from '../../../../../shared/device-preferences'

afterEach(() => { delete window.__guguFontScale })
it('preserves original body roles for all desktop choices and phone products/caps', () => {
  const choices = [14, 16, 18, 20, 24]
  for (const [index, size] of CHAT_FONT_SIZES.entries()) {
    delete window.__guguFontScale
    expect(scaledChatTextPx(16, size)).toBe(choices[index])
    expect(scaledChatTextPx(24, size)).toBe(24 * choices[index] / 16)
    for (const system of [0.85, 1, 1.5, 2, 3]) {
      window.__guguFontScale = system
      const body = Math.min(2, Math.max(0.85, system * choices[index] / 16))
      expect(scaledChatTextPx(16, size)).toBe(16 * body)
      expect(scaledChatTextPx(24, size)).toBe(24 * Math.min(1.25, 1 + (body - 1) / 2))
      if (size === 'standard') for (const px of [12, 14, 16, 20, 24]) expect(scaledChatTextPx(px, size)).toBe(scaledTextPx(px))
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
