import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativePhoneTexts } from '../../../../apps/desktop/shared/host-localization'
import { applyLocalePreference } from '../../../../apps/desktop/src/i18n/runtime'
import { iosAgentClient, type IOSAgentClient, type IOSHostState } from '../../../../apps/desktop/src/mobile/ios-host/iosAgentClient'
import { IOSHostRuntimeStore } from '../../../../apps/desktop/src/mobile/ios-host/iosHostRuntimeStore'

const native = vi.hoisted(() => ({
  configure: vi.fn<(input: { locale: string }) => Promise<unknown>>(), hostState: vi.fn(), addListener: vi.fn(async () => ({ remove: async () => {} })),
  hostCall: vi.fn(async () => { throw new Error('no settings here') }),
}))
vi.mock('@capacitor/core', async original => ({ ...await original<typeof import('@capacitor/core')>(),
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios', isPluginAvailable: () => true }, registerPlugin: () => native }))

const HOST = path.resolve(__dirname, '../../../../apps/mobile/ios/Host')
const sources = readdirSync(HOST).filter(name => name.endsWith('.swift')).map(name => [name, readFileSync(path.join(HOST, name), 'utf8')] as const)

afterEach(() => applyLocalePreference('zh-CN', false))

describe('what the iPhone host says', () => {
  it('asks only for sentences the build writes for it', () => {
    const asked = sources.flatMap(([, source]) => [...source.matchAll(/GuguPhoneText\.say\("(\w+)"\)/g)].map(([, key]) => key!))
    expect(asked.length).toBeGreaterThan(15)
    for (const locale of ['zh-CN', 'en-US'] as const) {
      expect(Object.keys(nativePhoneTexts(locale))).toEqual(expect.arrayContaining(asked))
    }
  })

  // GuguPhoneText.swift decodes the file as strings only: one nested entry and it reads none, so every sentence shows as its key.
  it('is written nothing but sentences', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      expect(Object.entries(nativePhoneTexts(locale)).filter(([, value]) => typeof value !== 'string')).toEqual([])
    }
  })

  it('writes no Chinese name, question or refusal of its own', () => {
    // The agent's instructions, and refusals only a program can cause.
    const kept = /let (?:recovery|system) = |是必填的"|GuguHostFailure\(code: "(?:runtime_asset_missing|invalid_runtime_\w+)"/
    expect(sources.flatMap(([name, source]) => source.split('\n')
      .filter(line => !/^\s*\/\//.test(line) && /"[^"]*\p{Script=Han}/u.test(line) && !kept.test(line)).map(line => `${name}: ${line.trim()}`))).toEqual([])
  })

  it('is told again when the App language changes', async () => {
    const binding = { ownerId: '11111111-1111-4111-8111-111111111111', deviceId: 'phone-x', installationId: '22222222-2222-4222-8222-222222222222' }
    const state = { ready: true, status: 'ready' } as IOSHostState
    const client = { available: () => true, configure: vi.fn(async () => state), state: vi.fn(async () => state), listen: vi.fn(async () => async () => {}),
      call: vi.fn(async () => { throw new Error('no settings here') }) } as unknown as IOSAgentClient
    const store = new IOSHostRuntimeStore({ getSnapshot: () => ({ status: 'ready', binding }), subscribe: () => () => {} }, client)
    const stop = store.start()
    await store.whenIdle()
    expect(client.configure).toHaveBeenCalledTimes(1)
    applyLocalePreference('en-US', false)
    await store.whenIdle()
    expect(client.configure).toHaveBeenCalledTimes(2)
    expect(store.getSnapshot().phase).toBe('configured')
    stop()
    applyLocalePreference('zh-CN', false)
    expect(client.configure).toHaveBeenCalledTimes(2)
  })

  it('is told the new language when it changes before the first answer', async () => {
    const ownerId = '11111111-1111-4111-8111-111111111111', installationId = '22222222-2222-4222-8222-222222222222'
    const binding = { ownerId, installationId, deviceId: `phone-${installationId}-${ownerId}` }
    const state = { ownerId, deviceId: binding.deviceId, status: 'ready', ready: true, taskTimeline: false, sessions: [], project: null, lastHeartbeatAt: null, error: null, errorCode: null }
    const answers: Array<(value: unknown) => void> = []
    native.configure.mockImplementation(() => new Promise(answer => { answers.push(answer) }))
    native.hostState.mockResolvedValue(state)
    const store = new IOSHostRuntimeStore({ getSnapshot: () => ({ status: 'ready', binding }), subscribe: () => () => {} }, iosAgentClient)
    const stop = store.start()
    applyLocalePreference('en-US', false)
    expect(native.configure.mock.calls.map(([input]) => input.locale)).toEqual(['zh-CN', 'en-US'])
    for (const answer of answers) answer(state)
    await store.whenIdle()
    expect(store.getSnapshot().phase).toBe('configured')
    expect(native.configure).toHaveBeenCalledTimes(2)
    stop()
  })
})
