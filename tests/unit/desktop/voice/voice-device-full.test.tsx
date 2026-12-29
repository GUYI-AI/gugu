// @vitest-environment jsdom
import { act, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { i18n } from '@/i18n'
import '@/i18n/registerSettingsCatalog'
import { publishRendererSession } from '@/lib/sessionPublication'
import { useVoiceInput } from '@/lib/voice/use-voice-input'
import { createGatewayVoiceAccess } from '@/lib/voice/voice-models'
import { UI_EVENTS } from '@/lib/uiEvents'
import { createNode, createReactHarness } from '../../../support/testHarness'

const fakes = vi.hoisted(() => ({
  status: vi.fn(),
  notify: vi.fn<(entry: { title?: string | (() => string); description?: () => string; action?: { label: string | (() => string); onClick: () => void } }) => void>(),
}))

vi.mock('@/platform', async original => {
  const value = await original<typeof import('@/platform')>()
  return { ...value, platform: { ...value.platform, readDeviceFreeCreditsStatus: fakes.status } }
})
vi.mock('@/lib/notices', () => ({ notify: fakes.notify, dismissNotice: vi.fn() }))
vi.mock('@/lib/devicePreferences', () => ({ readDevicePreferences: () => ({ voiceInputLanguage: 'auto' }) }))
vi.mock('@/lib/voice/voice-consent', () => ({ hasVoiceConsent: () => true }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: async () => ({ stop: async () => {} }) }))

const USER = 'fixture-first-account'
const otherUser = 'fixture-second-account'
const fakeSession = (id: string) => ({ access_token: 'fixture-not-a-credential', user: { id } }) as Session
const createAccess = () => createGatewayVoiceAccess(async () => 'fixture-transcription-model')

function VoiceButton() {
  const editor = useRef({ beginDictation: () => ({ append: vi.fn(), partial: vi.fn(), restore: vi.fn() }) } as unknown as PromptEditorRef)
  const { voice } = useVoiceInput(editor, createAccess)
  return <button type="button" onClick={voice.start}>Start dictation</button>
}

function stubTicket(reason: string, status = 201) {
  const fetch = vi.fn(async (_: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { action?: string }
    return body.action === 'issue'
      ? new Response(JSON.stringify(status === 201 ? { spend_blocked: { reason } } : { reason }), { status })
      : new Response(JSON.stringify({ revoked: true }))
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

async function dictate() {
  const harness = createReactHarness()
  await harness.render(createNode(VoiceButton, {}))
  await act(async () => harness.container.querySelector('button')!.click())
  return harness
}

beforeEach(async () => {
  fakes.notify.mockClear()
  fakes.status.mockReset()
  await i18n.changeLanguage('zh-CN')
  publishRendererSession('SIGNED_IN', fakeSession(USER))
})
afterEach(() => {
  publishRendererSession('SIGNED_OUT', null)
  vi.unstubAllGlobals()
})

it.each([
  ['zh-CN', '这台设备已有 5 个账号领过免费额度'],
  ['en-US', '5 accounts on this device have already claimed free credits'],
])('shows the actual device grant refusal in %s and opens the existing credit settings', async (lang, copy) => {
  await i18n.changeLanguage(lang)
  fakes.status.mockResolvedValue('device_full')
  const fetch = stubTicket('no_credits')
  const opened = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, opened)
  const harness = await dictate()
  try {
    await vi.waitFor(() => expect(fakes.notify).toHaveBeenCalledTimes(1))
    const entry = fakes.notify.mock.calls[0][0]
    expect(entry.description?.()).toBe(copy)
    expect(fakes.status).toHaveBeenCalledWith(USER)
    const voice = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body))).filter(({ purpose }) => purpose === 'voice_transcription')
    expect(voice.map(({ action }) => action)).toEqual(['issue', 'revoke'])
    expect(entry.action?.label).toBeTypeOf('function')
    expect((entry.action?.label as () => string)()).toBe(lang === 'zh-CN' ? '管理订阅' : 'Manage subscription')
    entry.action?.onClick()
    expect(opened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { section: 'subscriptions' } }))
  } finally {
    window.removeEventListener(UI_EVENTS.openSettings, opened)
    harness.cleanup()
  }
})

it.each([
  { reason: 'credits_exhausted', receipt: 'device_full', lookup: false },
  { reason: 'no_credits', receipt: null, lookup: true },
  { reason: 'no_credits', receipt: 'not_confirmed', lookup: true },
])('keeps the existing quota handling for $reason / $receipt', async ({ reason, receipt, lookup }) => {
  fakes.status.mockResolvedValue(receipt)
  stubTicket(reason)
  const harness = await dictate()
  try {
    await vi.waitFor(() => expect(fakes.notify).toHaveBeenCalledTimes(1))
    const entry = fakes.notify.mock.calls[0][0]
    expect(entry.title).toBe('积分已用完，充值后继续')
    expect(entry.description).toBeUndefined()
    expect(entry.action?.label).toBe('充值')
    expect(fakes.status.mock.calls.length > 0).toBe(lookup)
  } finally { harness.cleanup() }
})

it('does not treat a remote reason string as the local device receipt', async () => {
  fakes.status.mockResolvedValue('device_full')
  stubTicket('device_full', 402)
  const harness = await dictate()
  try {
    await vi.waitFor(() => expect(fakes.notify).toHaveBeenCalledTimes(1))
    const entry = fakes.notify.mock.calls[0][0]
    expect(entry.description?.()).not.toContain('这台设备')
    expect(entry.title).not.toBe('积分已用完，充值后继续')
    expect(entry.action).toBeUndefined()
    expect(fakes.status).not.toHaveBeenCalled()
  } finally { harness.cleanup() }
})

it('does not surface another account’s receipt if the active login changes during lookup', async () => {
  let release: ((value: string) => void) | undefined
  fakes.status.mockImplementation(() => new Promise<string>(resolve => { release = resolve }))
  stubTicket('no_credits')
  const harness = await dictate()
  try {
    await vi.waitFor(() => expect(fakes.status).toHaveBeenCalledExactlyOnceWith(USER))
    await act(async () => {
      publishRendererSession('SIGNED_IN', fakeSession(otherUser))
      release?.('device_full')
    })
    expect(fakes.notify).toHaveBeenCalledTimes(1)
    const entry = fakes.notify.mock.calls[0][0]
    expect(entry.description?.()).not.toContain('这台设备')
    expect(entry.title).not.toBe('积分已用完，充值后继续')
    expect(entry.action).toBeUndefined()
  } finally { harness.cleanup() }
})
