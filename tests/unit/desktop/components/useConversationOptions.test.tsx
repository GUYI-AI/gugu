// @vitest-environment jsdom
import { act, isValidElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionpageSessionOptionsWithMenu } from '@main/core/session-timeline/session-model-menu'
import type { ModelSwitchPlan } from '@renderer/features/sessions/session-config/model-switch-plan'
import type { SessionReloadConfirm } from '@renderer/features/sessions/session-reload-confirm'
import type { Reading } from '@/lib/replica'
import type { conversationOptionClient } from '@/components/session-watch/sessionTimelineClient'
import { useConversationOptions } from '@/components/chat/useConversationOptions'

type Options = SessionpageSessionOptionsWithMenu
type Target = Parameters<typeof useConversationOptions>[0]
type Client = ReturnType<typeof conversationOptionClient>
type ReplicaArgs = [deviceId: string, sessionId: string, local: boolean, phoneHost: boolean]

const io = vi.hoisted(() => {
  const setReplica = vi.fn<(options: Options) => void>()
  return {
    read: vi.fn<Client['read']>(),
    set: vi.fn<Client['set']>(),
    reload: vi.fn<Client['reload']>(),
    setReplica,
    at: vi.fn((..._args: ReplicaArgs) => ({ set: setReplica })),
    refresh: vi.fn<(...args: ReplicaArgs) => Promise<void>>(),
    reading: vi.fn<(_replica: unknown, args: ReplicaArgs | null) => Reading<Options>>(),
    plan: vi.fn<(id: string) => ModelSwitchPlan>(),
  }
})

vi.mock('@/components/session-watch/sessionTimelineClient', () => ({
  conversationOptionClient: () => ({ read: io.read, set: io.set, reload: io.reload }),
}))
vi.mock('@/lib/replica', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/replica')>(),
  replica: () => ({ at: io.at, refresh: io.refresh }),
  useReplica: io.reading,
}))
vi.mock('@/components/session-watch/session-model-menu', () => ({
  sessionModelView: () => ({ groups: [], selectedId: 'current', plan: io.plan, lockedModels: [] }),
}))
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgent: () => ({ state: 'unknown' }) }))
vi.mock('@renderer/features/sessions/session-reload-confirm', () => ({ SessionReloadConfirm: () => null }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))

const target = { deviceId: 'host-a', sessionId: 'chat-a', local: false, phoneHost: true }
const options = {
  mode: null,
  model: { selected: 'current', available: [{ id: 'current', name: 'Current' }] },
  effort: { selected: 'balanced', available: [{ id: 'balanced', name: 'Balanced' }] },
  fast: { selected: 'off', available: [{ id: 'off', name: 'Off' }, { id: 'on', name: 'On' }] },
  modelMenu: { agentName: 'Agent', platformModels: [], ownCatalog: null, ownAuth: null, steers: true },
} satisfies Options

let root: Root | undefined
let latest: ReturnType<typeof useConversationOptions> | undefined

function View({ target }: { target: Target }) {
  latest = useConversationOptions(target, 'Agent')
  return null
}

function current() {
  if (!latest) throw new Error('conversation options did not render')
  return latest
}

function confirmation() {
  const element = current().confirmation
  if (!isValidElement<ComponentProps<typeof SessionReloadConfirm>>(element)) {
    throw new Error('missing model restart confirmation')
  }
  return element.props
}

async function render(target: Target) {
  root ??= createRoot(document.createElement('div'))
  await act(async () => { root?.render(<View target={target} />) })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  io.read.mockResolvedValue(options)
  io.set.mockResolvedValue(options)
  io.reload.mockResolvedValue(options)
  io.refresh.mockResolvedValue()
  io.reading.mockReturnValue({ state: 'value', value: options, stale: false, error: null })
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  latest = undefined
  vi.unstubAllGlobals()
})

describe('useConversationOptions', () => {
  it('holds off reads while the host is away and asks for the catalog when reachable', async () => {
    io.reading.mockReturnValue({ state: 'unknown' })
    await render({ ...target, reachable: false })
    expect(io.reading.mock.lastCall?.[1]).toBeNull()

    await act(async () => { current().props.onModelMenuOpen?.() })
    expect(io.read).not.toHaveBeenCalled()

    await render(target)
    expect(io.reading.mock.lastCall?.[1]).toEqual(['host-a', 'chat-a', false, true])
    expect(io.read).not.toHaveBeenCalled()
    await act(async () => { current().props.onModelMenuOpen?.() })
    expect(io.read).toHaveBeenCalledExactlyOnceWith({ includeOwnModelCatalog: true })
    expect(io.at).toHaveBeenCalledExactlyOnceWith('host-a', 'chat-a', false, true)
    expect(io.setReplica).toHaveBeenCalledExactlyOnceWith(options)
  })

  it('deduplicates an in-flight Fast write and keeps catalog reads quiet until it settles', async () => {
    const response = Promise.withResolvers<Options>()
    io.set.mockReturnValueOnce(response.promise)
    await render(target)
    expect(current().props.fastMode).toBe(false)
    expect(current().steers).toBe(true)

    await act(async () => {
      current().props.onFastModeChange?.(true)
      current().props.onFastModeChange?.(true)
    })
    expect(io.set).toHaveBeenCalledExactlyOnceWith('fast', 'on')
    expect(current().fastModePending).toBe(true)
    await act(async () => { current().props.onModelMenuOpen?.() })
    expect(io.read).not.toHaveBeenCalled()

    await act(async () => { response.resolve(options) })
    expect(io.setReplica).toHaveBeenCalledExactlyOnceWith(options)
    expect(current().fastModePending).toBe(false)

    await act(async () => { current().props.onFastModeChange?.(false) })
    expect(io.set).toHaveBeenCalledTimes(1)
  })

  it('keeps an old conversation failure away from the new pending write', async () => {
    const old = Promise.withResolvers<Options>()
    const next = Promise.withResolvers<Options>()
    io.set.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    await render(target)
    await act(async () => { current().props.onFastModeChange?.(true) })
    await render({ ...target, sessionId: 'chat-b' })
    expect(current().fastModePending).toBe(false)

    await act(async () => { current().props.onFastModeChange?.(true) })
    await act(async () => { old.reject(new Error('old target rejected the option')) })
    expect(current().fastModePending).toBe(true)
    expect(confirmation().isReloading).toBe(true)
    expect(current().props.notice).toBeUndefined()

    await act(async () => { next.reject(new Error('new target rejected the option')) })
    expect(current().fastModePending).toBe(false)
    expect(current().props.notice?.message).toBe('new target rejected the option')
    await act(async () => { current().props.notice?.onDismiss?.() })
    expect(current().props.notice).toBeUndefined()
  })

  it('keeps the last options after a failed refresh and retries the same entry', async () => {
    io.reading.mockReturnValue({ state: 'value', value: options, stale: true, error: new Error('read again failed') })
    await render(target)
    expect(current().props.selectedEffort).toBe('balanced')
    expect(current().props.notice?.message).toBe('read again failed')

    await act(async () => { current().props.notice?.onDismiss?.() })
    expect(io.refresh).toHaveBeenCalledExactlyOnceWith('host-a', 'chat-a', false, true)
  })

  it('uses the wire value for hot switches and confirms a reload against the chosen model', async () => {
    await render(target)
    io.plan.mockReturnValueOnce({ kind: 'hot', modelId: 'hot', wireValue: 'provider/hot' })
    await act(async () => { current().props.onModelChange?.('hot') })
    expect(io.set).toHaveBeenCalledExactlyOnceWith('model', 'provider/hot')
    expect(confirmation().open).toBe(false)

    io.plan.mockReturnValueOnce({ kind: 'reload', modelId: 'own', displayName: 'Own model', source: 'harness' })
    await act(async () => { current().props.onModelChange?.('own') })
    expect(confirmation()).toMatchObject({ open: true, target: 'Own model', reason: 'model-switch' })
    expect(io.reload).not.toHaveBeenCalled()

    await act(async () => { await confirmation().onConfirm() })
    expect(io.reload).toHaveBeenCalledExactlyOnceWith({ modelId: 'own', label: 'Own model', source: 'own' })
    expect(confirmation().open).toBe(false)
  })
})
