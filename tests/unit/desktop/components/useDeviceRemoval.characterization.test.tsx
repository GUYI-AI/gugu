// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceMachine } from '@gugu/core/shared/deviceMachines'
import type { Device } from '@gugu/core/shared/types/chat'
import { useDeviceRemoval } from '@/components/settings/useDeviceRemoval'
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext'
import { clickElement, createReactHarness } from '../../../support/testHarness'

const forget = vi.hoisted(() => vi.fn(async (_id: string) => {}))
vi.mock('@/hooks/useSshMachines', () => ({
  useSshMachines: () => ({ addresses: null, forget }),
}))

function device(id: string, current = false): Device {
  return {
    device_id: id,
    label: id,
    hostname: 'fixture.local',
    platform: 'mac',
    status: 'online',
    last_seen_at: '2026-07-02T00:00:00.000Z',
    is_online: true,
    is_current_device: current,
    capabilities: { terminals: [], runtimes: [], host_runtime_capability: 0 },
  }
}

const current = device('current', true)
const first = device('first')
const second = device('second')
const machines: readonly DeviceMachine[] = [{
  key: 'fixture', device: current, configurations: [current, first, second], current: true,
}]

function RemovalControls({ ids, onRemoved }: { ids: readonly string[]; onRemoved: () => void }) {
  const removal = useDeviceRemoval(machines, { onRemoved })
  return <>
    <button data-testid="batch" onClick={() => removal.openRemoveDevices(ids)}>Open batch</button>
    <button data-testid="first" onClick={() => removal.openRemove(first)}>Open first</button>
    <button data-testid="second" onClick={() => removal.openRemove(second)}>Open second</button>
    {removal.dialogs}
  </>
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  forget.mockClear()
})
afterEach(() => harness.cleanup())

async function renderRemoval(ids: readonly string[]) {
  const remove = vi.fn<DevicesContextValue['remove']>().mockResolvedValue(undefined)
  const listBoundAgents = vi.fn<DevicesContextValue['listBoundAgents']>().mockResolvedValue([])
  const onRemoved = vi.fn()
  const value: DevicesContextValue = {
    devices: [current, first, second], loading: false, error: null,
    refresh: async () => {}, rename: async () => {}, remove, listBoundAgents,
  }
  await harness.render(
    <DevicesContext.Provider value={value}>
      <RemovalControls ids={ids} onRemoved={onRemoved} />
    </DevicesContext.Provider>,
  )
  return { remove, listBoundAgents, onRemoved }
}

function dialog() {
  return document.body.querySelector('[data-testid="settings-device-remove-dialog"]')
}

function open(mode: 'batch' | 'first' | 'second') {
  return clickElement(harness.container.querySelector<HTMLElement>(`[data-testid="${mode}"]`)!)
}

function confirm() {
  return clickElement(dialog()!.querySelector<HTMLButtonElement>('button[data-variant="danger"]')!)
}

describe('device removal confirmation', () => {
  it('skips the current endpoint and retries only the versions left after a partial failure', async () => {
    const { remove, listBoundAgents, onRemoved } = await renderRemoval(['current', 'first', 'second'])
    remove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('fixture failure'))

    await open('batch')
    expect(listBoundAgents.mock.calls).toEqual([['first'], ['second']])
    await confirm()

    expect(remove.mock.calls).toEqual([['first', { cascade: false }], ['second', { cascade: false }]])
    expect(forget.mock.calls).toEqual([['first']])
    expect(onRemoved).toHaveBeenCalledTimes(1)
    expect(dialog()).not.toBeNull()
    await confirm()

    expect(remove.mock.calls).toEqual([
      ['first', { cascade: false }], ['second', { cascade: false }], ['second', { cascade: false }],
    ])
    expect(forget.mock.calls).toEqual([['first'], ['second']])
    expect(onRemoved).toHaveBeenCalledTimes(2)
    expect(dialog()).toBeNull()
  })

  it('does not open the batch dialog or read agents for an unrecognized endpoint', async () => {
    const { remove, listBoundAgents } = await renderRemoval(['first', 'unknown'])
    await open('batch')
    expect(dialog()).toBeNull()
    expect(listBoundAgents).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('ignores an agent list that resolves after another confirmation opens', async () => {
    const { remove, listBoundAgents } = await renderRemoval([])
    const earlier = Promise.withResolvers<Awaited<ReturnType<DevicesContextValue['listBoundAgents']>>>()
    listBoundAgents.mockReturnValueOnce(earlier.promise)

    await open('first')
    await open('second')
    await act(async () => earlier.resolve([{ id: 'old', display_name: 'Earlier agent', avatar: null }]))

    expect(dialog()?.textContent).not.toContain('Earlier agent')
    expect(dialog()?.querySelector('input[type="checkbox"]')).toBeNull()
    await confirm()
    expect(remove).toHaveBeenCalledExactlyOnceWith('second', { cascade: false })
  })
})
