// @vitest-environment jsdom
import { act, useRef, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import type { PromptEditorRef } from '@gugu/session-ui/react/components'
import { createNode, createReactHarness } from '../../../support/testHarness'

type Ask = { title: string; description: ReactNode; confirmLabel: string; variant: string; onSuccess: () => void; onClose: () => void }
const fakes = vi.hoisted(() => ({
  ask: vi.fn<(id: string, args: Ask) => void>(), microphone: vi.fn(async () => ({ stop: async () => {} })), dictation: vi.fn(),
  /** The account's row on the server, and what this device holds of it. */
  server: {} as Record<string, unknown>, held: undefined as Record<string, unknown> | undefined, unreachable: false,
}))
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: fakes.ask }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: fakes.microphone }))
vi.mock('@/lib/devicePreferences', () => ({ readDevicePreferences: () => ({ voiceInputLanguage: 'auto' }) }))
vi.mock('@/lib/replica', async original => ({ ...await original<object>(), replicaAccount: () => ({ id: 'me', live: true }) }))
vi.mock('@/lib/ownSettings', () => ({
  ownSettings: { peekValue: () => fakes.held },
  readOwnSettings: async () => { if (fakes.unreachable) throw new Error('offline'); return fakes.held = { ...fakes.server } },
  updateOwnSettingsKey: async (_user: string, _scope: string, key: string, edit: (value: unknown) => unknown) => {
    if (fakes.unreachable) throw new Error('offline')
    fakes.server[key] = edit(fakes.server[key]); fakes.held = { ...fakes.server }
  },
}))

const network = vi.fn(async () => new Response('{}', { status: 500 }))
const connect = vi.fn(async () => new Promise<never>(() => {}))
async function composer(user: { id: string } | null = { id: 'me' }) {
  // A fresh module is an app that just started: only the account remembers.
  vi.resetModules()
  await (await import('@/i18n')).i18n.changeLanguage('zh-CN')
  const { useVoiceInput } = await import('@/lib/voice/use-voice-input')
  const { publishRendererSession } = await import('@/lib/sessionPublication')
  if (user) publishRendererSession('SIGNED_IN', { access_token: 'fixture-not-a-credential', user } as Session)
  function VoiceButton() {
    const draft = () => { fakes.dictation(); return { append: vi.fn(), partial: vi.fn(), restore: vi.fn() } }
    const editor = useRef({ beginDictation: draft } as unknown as PromptEditorRef)
    const { voice } = useVoiceInput(editor, () => ({ connect, dispose: vi.fn() }))
    return <button type="button" onClick={voice.start}>Start dictation</button>
  }
  const harness = createReactHarness()
  await harness.render(createNode(VoiceButton, {}))
  return { harness, press: () => act(async () => { harness.container.querySelector('button')!.click(); await new Promise(resolve => setTimeout(resolve, 20)) }) }
}
const answer = (pick: 'onSuccess' | 'onClose') => act(async () => { fakes.ask.mock.lastCall![1][pick](); await new Promise(resolve => setTimeout(resolve, 20)) })
const recordings = () => fakes.microphone.mock.calls.length

beforeEach(() => {
  fakes.server = {}; fakes.held = {}; fakes.unreachable = false
  vi.clearAllMocks(); vi.stubGlobal('fetch', network)
})
afterEach(() => vi.unstubAllGlobals())

it('asks before the first recording, and nothing listens, connects or uploads until the person agrees', async () => {
  const { harness, press } = await composer()
  await press()
  await press()
  expect(fakes.ask).toHaveBeenCalledOnce()
  expect(fakes.ask.mock.calls[0][1]).toMatchObject({ title: '开始语音输入？', confirmLabel: '开始', variant: 'default' })
  const body = document.createElement('div'); body.innerHTML = renderToStaticMarkup(fakes.ask.mock.calls[0][1].description)
  expect(body.querySelector('p')!.textContent).toBe('说的话会转成文字，咕咕不保存录音。')
  expect([body.querySelector('a')!.textContent, body.querySelector('a')!.href]).toEqual(['查看《隐私政策》', 'https://gugu.nextmind.space/zh/privacy.html#voice'])
  expect([recordings(), connect.mock.calls.length, network.mock.calls.length, fakes.dictation.mock.calls.length]).toEqual([0, 0, 0, 0])
  await answer('onSuccess')
  expect(recordings()).toBe(1)
  expect(connect).toHaveBeenCalledOnce()
  expect(fakes.server).toEqual({ voiceInputConsent: 'openai' })
  await harness.cleanup()
})
it('records nothing after Cancel, and asks again at the next press', async () => {
  const { harness, press } = await composer()
  await press()
  await answer('onClose')
  expect([recordings(), connect.mock.calls.length, network.mock.calls.length]).toEqual([0, 0, 0])
  expect(fakes.server).toEqual({})
  await press()
  expect(fakes.ask).toHaveBeenCalledTimes(2)
  await harness.cleanup()
})
it('never asks again after a restart or on another device', async () => {
  fakes.server = { voiceInputConsent: 'openai' }
  // First with the row not read yet, as on a new device; then with the row held.
  for (const held of [undefined, { ...fakes.server }]) {
    fakes.held = held
    const { harness, press } = await composer()
    await press()
    expect(recordings()).toBe(1)
    fakes.microphone.mockClear()
    await harness.cleanup()
  }
  expect(fakes.ask).not.toHaveBeenCalled()
})
it('asks again when the recordings go to someone else', async () => {
  fakes.server = { voiceInputConsent: 'another-provider' }; fakes.held = { ...fakes.server }
  const { harness, press } = await composer()
  await press()
  expect(fakes.ask).toHaveBeenCalledOnce()
  expect(recordings()).toBe(0)
  await harness.cleanup()
})
it('asks when the account cannot be read, and starts even if the answer cannot be stored', async () => {
  fakes.unreachable = true
  const { harness, press } = await composer()
  await press()
  await answer('onSuccess')
  expect(recordings()).toBe(1)
  await harness.cleanup()
})
it('asks on every press when no account is signed in, and keeps no answer', async () => {
  const { harness, press } = await composer(null)
  await press()
  expect(fakes.ask).toHaveBeenCalledOnce()
  expect([recordings(), connect.mock.calls.length, network.mock.calls.length, fakes.dictation.mock.calls.length]).toEqual([0, 0, 0, 0])
  await answer('onClose')
  await press()
  expect(fakes.ask).toHaveBeenCalledTimes(2)
  expect([recordings(), fakes.server]).toEqual([0, {}])
  await harness.cleanup()
})
