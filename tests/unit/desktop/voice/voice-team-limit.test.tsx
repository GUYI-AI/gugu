// @vitest-environment jsdom
import { act, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { i18n } from '@/i18n'
import { publishRendererSession } from '@/lib/sessionPublication'
import { useVoiceInput } from '@/lib/voice/use-voice-input'
import { createVoiceAccess, gatewayVoiceInvoke } from '@/lib/voice/voice-access'
import { createNode, createReactHarness } from '../../../support/testHarness'

const fakes = vi.hoisted(() => ({
  notify: vi.fn<(entry: { title?: string | (() => string); description?: () => string; action?: unknown }) => void>(),
}))
// The edition is what knows the service's words for a limit; the team edition is not part of this repository.
vi.mock('@gugu/edition/shared', async (original) => {
  const { edition, ...rest } = await original<typeof import('@gugu/edition/shared')>()
  const stops = new Map([['team_member_monthly_cap_reached', 'team-monthly-cap-reached'], ['team_credits_exhausted', 'team-credits-exhausted']])
  return { ...rest, edition: { ...edition, creditStop: (code: string) => stops.get(code) ?? null } }
})
vi.mock('@/lib/notices', () => ({ notify: fakes.notify, dismissNotice: vi.fn() }))
vi.mock('@/lib/devicePreferences', () => ({ readDevicePreferences: () => ({ voiceInputLanguage: 'auto' }) }))
vi.mock('@/lib/voice/voice-consent', () => ({ hasVoiceConsent: () => true }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: async () => ({ stop: async () => {} }) }))
vi.mock('@gugu/core/cloud/optionalServices', async (original) => ({ ...await original<object>(), capabilityOffered: async () => true }))
vi.mock('@gugu/core/cloud/config', async (original) => ({
  ...await original<object>(), getSupabaseUrl: () => 'https://fixture.example.test', getSupabaseAnonKey: () => 'fixture-anon',
}))

function VoiceButton() {
  const editor = useRef({ beginDictation: () => ({ append: vi.fn(), partial: vi.fn(), restore: vi.fn(), retain: () => true }) } as unknown as PromptEditorRef)
  const { voice } = useVoiceInput(editor, () => createVoiceAccess(body => gatewayVoiceInvoke(body, 'team-account'), async () => 'gpt-live-transcribe'))
  return <button type="button" onClick={voice.start}>Start dictation</button>
}

beforeEach(() => {
  fakes.notify.mockClear()
  publishRendererSession('SIGNED_IN', { access_token: 'fixture-not-a-credential', user: { id: 'team-account' } } as Session)
})
afterEach(() => {
  publishRendererSession('SIGNED_OUT', null)
  vi.unstubAllGlobals()
})

// What model-access answers a team account (gugu-cloud `loginTicketDatabaseError`): the generic reason, and which limit.
it.each([
  ['zh-CN', 'team_member_monthly_cap_reached', '你本月的积分额度已用完，仅暂停你的 AI 使用。请联系管理员调高上限。'],
  ['zh-CN', 'team_credits_exhausted', null],
  ['en-US', 'team_member_monthly_cap_reached', 'You have used your monthly credit limit. Only your AI use is paused. Ask an administrator to raise the limit.'],
  ['en-US', 'team_credits_exhausted', null],
])('in %s a %s refusal names the team limit and offers no personal top-up', async (lang, reasonCode, description) => {
  await i18n.changeLanguage(lang)
  vi.stubGlobal('fetch', async () => Response.json({ reason: 'credits_exhausted', reason_code: reasonCode, error: 'log only' }, { status: 402 }))
  const harness = createReactHarness()
  await harness.render(createNode(VoiceButton, {}))
  try {
    await act(async () => harness.container.querySelector('button')!.click())
    await vi.waitFor(() => expect(fakes.notify).toHaveBeenCalled())
    const entry = fakes.notify.mock.calls[0][0]
    const { translateSessionMessage } = await import('@renderer/localization/locale-store')
    expect(entry.description?.()).toBe(description ?? translateSessionMessage('transcript.sharedCreditsExhausted'))
    expect(entry.description?.()).not.toContain('transcript.')
    expect(entry.action).toBeUndefined()
  } finally { harness.cleanup() }
})
