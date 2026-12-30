import { observable, runInAction } from 'mobx'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { AppDevicePickerLayer, chooseAppDevice, reportPickedDevices } from '@renderer/features/apps/app-device-picker'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import type { RemoteHostDevice } from '@/session/shared/remote-hosts'
import uiCss from '@/session/app-runtime/ui/ui.css?raw'
import '@/styles/tokens.css'
import '@renderer/index.css'

/**
 * `<gugu-device-picker>` (API 81) from the press to the pick: the real element in this document, its press opening the
 * host's real list where it was pressed, and what main would be told. Only the bridge between the two is stood in for.
 */
type Device = { id: string; name: string; online: boolean }
const reported = vi.hoisted(() => [] as Record<string, Device>[])
vi.mock('@renderer/lib/ipc', async original => ({ ...await original<object>(),
  rpc: { extensions: { setPickedDevices: async ({ devices }: { devices: Record<string, Device> }) => { reported.push(devices); tell?.(devices.atlas) } } } }))
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => { const hosts = observable.map<string, { device: RemoteHostDevice }>(); return { remoteHostsStore: { hasReadDevices: true,
  hosts, start: vi.fn(), canAddMachine: false, device: (id: string) => hosts.get(id)?.device,
  connectionState: (id: string) => hosts.get(id)?.device.isOnline ? 'connected' : 'offline', wakeCloudComputer: vi.fn(),
} } })

const STUDIO = '11111111-1111-4111-8111-111111111111'
const host = (isOnline: boolean) => runInAction(() => remoteHostsStore.hosts.set(STUDIO, { link: 'open', synced: true,
  device: { id: STUDIO, label: 'Studio', isOnline, platform: 'linux', lastSeenAt: null, sessionDigest: null, directTerminal: true, hostKind: 'server', connectVia: 'ssh' } } as never))
let context: { themeMode: 'light'; locale: string; device?: Device } = { themeMode: 'light', locale: 'en-US' }
let push: ((next: typeof context) => void) | undefined
let tell: ((device: Device | undefined) => void) | undefined
let harness: ReturnType<typeof createReactHarness>
let guest: HTMLElement
let stop: () => void

beforeEach(async () => {
  await page.viewport(900, 600)
  harness = createReactHarness()
  reported.length = 0
  host(true)
  guest = document.createElement('div')
  // The layer of an App's page shown as a modal (app-view-layer.tsx): the list has to open above it to be pressed.
  guest.style.cssText = 'position:fixed;left:40px;top:30px;width:500px;height:300px;z-index:calc(var(--z-settings) + 1)'
  guest.innerHTML = '<div style="padding:50px 0 0 120px">On <gugu-device-picker></gugu-device-picker></div>'
  ;(window as unknown as { gugu: unknown }).gugu = {
    getContext: async () => context,
    onContextChanged: (handler: typeof push) => { push = handler },
    chooseDevice: (at: { x: number; y: number; width: number; height: number }) => {
      // In this document the element's box is the window's; a page measures from its own corner.
      const box = guest.getBoundingClientRect()
      return chooseAppDevice(guest, null, { ...at, x: at.x - box.x, y: at.y - box.y, viewport: box.width, extensionId: 'atlas', webContentsId: 1 })
    },
  }
  await import('@/session/app-runtime/ui/ui-entry')
  tell = device => { context = { themeMode: 'light', locale: 'en-US', ...(device ? { device } : {}) }; push?.(context) }
  document.body.append(guest)
  await harness.render(<AppDevicePickerLayer />)
  stop = reportPickedDevices()
})
afterEach(async () => { stop(); guest.remove(); await harness.cleanup() })

it('opens the host’s list at the pressed element and hands the App the one computer picked', async () => {
  const picker = guest.querySelector('gugu-device-picker') as HTMLElement & { value?: string }
  const button = page.getByRole('button', { name: 'This computer' })
  await expect.element(button).toBeVisible()
  expect(picker.value).toBeUndefined()
  expect(reported).toEqual([{}])
  const changes: (string | undefined)[] = []
  picker.addEventListener('change', () => changes.push(picker.value))

  await userEvent.click(button)
  const row = page.getByRole('menuitem', { name: /Studio/ })
  await expect.element(row).toBeVisible()
  expect(guest.textContent, 'the page never holds the list').not.toContain('Studio')
  const pressed = picker.getBoundingClientRect(), menu = document.querySelector('[data-slot="dropdown-menu-content"]')!.getBoundingClientRect()
  expect(Math.abs(menu.left - pressed.left)).toBeLessThanOrEqual(2)
  expect(menu.top - pressed.bottom).toBeGreaterThanOrEqual(0)
  expect(menu.top - pressed.bottom).toBeLessThanOrEqual(12)

  await userEvent.click(row)
  await expect.element(page.getByRole('button', { name: 'Studio' })).toBeVisible()
  await vi.waitFor(() => expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull())
  expect(reported.at(-1)).toEqual({ atlas: { id: `device:${STUDIO}`, name: 'Studio', online: true } })
  expect(changes).toEqual([`device:${STUDIO}`])

  host(false)
  await expect.element(page.getByRole('button', { name: /Studio.*Offline/ })).toBeVisible()
  expect(changes, 'going offline is not another pick').toHaveLength(1)
  runInAction(() => remoteHostsStore.hosts.delete(STUDIO))
  await expect.element(page.getByRole('button', { name: 'This computer' })).toBeVisible()
  expect(changes).toEqual([`device:${STUDIO}`, undefined])
})

it('keeps a row\'s own pick in that element, and leaves the App\'s alone (own)', async () => {
  const card = (id: string | undefined) => id === `device:${STUDIO}` ? { id, name: 'Studio', online: true, thisComputer: false } : { id: 'device:here', name: 'Air', online: true, thisComputer: true }
  const gugu = (window as unknown as { gugu: Record<string, unknown> }).gugu
  gugu.deviceCard = async (id?: string) => card(id)
  // As main does it: the list takes the computer's bare id (`local` this one, '' none yet) and answers in the same words.
  gugu.chooseDevice = async (at: { x: number; y: number; width: number; height: number; own?: boolean; value?: string }) => {
    const box = guest.getBoundingClientRect()
    const held = at.value === 'device:here' ? 'local' : at.value?.slice('device:'.length) ?? ''
    const picked = await chooseAppDevice(guest, null, { ...at, x: at.x - box.x, y: at.y - box.y, viewport: box.width, own: at.own, value: held, extensionId: 'atlas', webContentsId: 1 })
    return picked === null ? undefined : card(picked === 'local' ? undefined : `device:${picked}`)
  }
  const rows = document.createElement('div')
  rows.innerHTML = '<p>Nightly <gugu-device-picker own></gugu-device-picker></p><p>Backup <gugu-device-picker own></gugu-device-picker></p>'
  guest.append(rows)
  const [first, second] = [...rows.querySelectorAll('gugu-device-picker')] as (HTMLElement & { value?: string; device: { name: string } | null })[]
  const changes: (string | undefined)[] = []
  first!.addEventListener('change', () => changes.push(first!.value))
  const before = reported.length
  await vi.waitFor(() => expect(first!.device?.name).toBe('Air'))

  await userEvent.click(first!)
  await userEvent.click(page.getByRole('menuitem', { name: /Studio/ }))
  await vi.waitFor(() => expect(changes).toEqual([`device:${STUDIO}`]))
  expect(first!.device?.name).toBe('Studio')
  expect([second!.value, second!.device?.name]).toEqual([undefined, 'Air'])
  expect(reported, 'the App\'s own pick is not moved').toHaveLength(before)

  second!.value = `device:${STUDIO}`
  await vi.waitFor(() => expect(second!.device?.name).toBe('Studio'))
})

it('shows a long computer name whole, with every name of the list starting at the same edge', async () => {
  const name = 'living-room-workstation-ubuntu'
  runInAction(() => remoteHostsStore.hosts.set(STUDIO, { ...remoteHostsStore.hosts.get(STUDIO)!,
    device: { ...remoteHostsStore.hosts.get(STUDIO)!.device, label: name, isOnline: false, lastSeenAt: new Date(Date.now() - 4 * 3600_000).toISOString() } }))
  await userEvent.click(guest.querySelector('gugu-device-picker')!)
  await expect.element(page.getByRole('menuitem', { name: new RegExp(name) })).toBeVisible()
  const shown = (text: string) => [...document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-content"] span[title]')].find(span => span.textContent === text)!
  expect(shown(name).scrollWidth).toBeLessThanOrEqual(shown(name).clientWidth)
  expect(shown(name).getBoundingClientRect().left).toBe(shown('This computer').getBoundingClientRect().left)
  await userEvent.keyboard('{Escape}')
})

it('closes on Escape with nothing picked', async () => {
  runInAction(() => remoteHostsStore.hosts.delete(STUDIO))
  const before = reported.length
  await userEvent.click(page.getByRole('button', { name: 'This computer' }))
  await expect.element(page.getByRole('menuitem', { name: /This computer/ })).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull())
  expect(reported).toHaveLength(before)
})

it('takes no room on a host without the list (a phone)', async () => {
  const { chooseDevice: _, ...phone } = (window as unknown as { gugu: Record<string, unknown> }).gugu
  ;(window as unknown as { gugu: unknown }).gugu = phone
  const style = document.createElement('style')
  style.textContent = uiCss
  document.head.append(style)
  const picker = document.createElement('gugu-device-picker')
  guest.append(picker)
  await vi.waitFor(() => expect(getComputedStyle(picker).display).toBe('none'))
  style.remove()
})
