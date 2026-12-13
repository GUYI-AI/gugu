import { afterEach, expect, it, vi } from 'vitest'
import { createSessionChatContext } from '@renderer/lib/chat/shared-chat-context'

vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))

afterEach(() => {
  delete window.__guguFontScale
})

it('scales the agent transcript with 150% phone system text', () => {
  window.__guguFontScale = 1.5
  const context = createSessionChatContext(true)
  try {
    expect(context.config.roles.body.size).toBe(22.5)
    expect(context.config.roles.body.lineHeight).toBe(36)
    expect(context.config.roles.h1.size).toBe(30)
  } finally {
    context.dispose()
  }
})
