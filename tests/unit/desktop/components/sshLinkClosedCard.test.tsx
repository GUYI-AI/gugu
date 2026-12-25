// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createReactHarness, device } from '../../../support/testHarness'
import type { SshLinkFailure } from '../../../../apps/desktop/shared/ssh-link'
import { SshLinkSignIn } from '@/components/SshLinkSignIn'
import { dismissNotice, persistentNotices } from '@/lib/notices'
import { readEntries } from '@/lib/notification-center'
import { openDeviceRecovery } from '@/lib/deviceActionsIntent'
import { showSshStatusInPlace } from '@/lib/sshLinkNotice'

// A closed 「connection」 card for an SSH machine, when the trouble ended while no card was up (another account was shown,
// the app was closed): the next trouble shows again. A window that has not read the link yet knows nothing about it.
const state = vi.hoisted(() => ({ problems: new Map<string, string | null>() }))
const host = device('ssh-box', [], { label: 'Box' })
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [host] }) }))
vi.mock('@/hooks/useSshLinkProblems', () => {
  const machines = new Set(['ssh-box'])
  return { useSshLinkProblems: () => state.problems, useSshMachineIds: () => machines }
})
vi.mock('@/lib/deviceActionsIntent', () => ({ openDeviceRecovery: vi.fn() }))
vi.mock('@/lib/sshLinkChannel', () => ({
  isSshMachine: () => true,
  subscribeSshSignInPrompts: () => () => {},
  subscribeSshUpgradeEvents: () => () => {},
  answerSshSignInPrompt: vi.fn(), requestSshServerUpgrade: vi.fn(), sshReinstallCommand: vi.fn(),
}))

const key = 'ssh-link:ssh-box'
const card = () => persistentNotices.read().find((notice) => notice.key === key)
let harness = createReactHarness()
async function openWindow(problem: SshLinkFailure | null | undefined) {
  harness.cleanup()
  harness = createReactHarness()
  state.problems = new Map(problem === undefined ? [] : [['ssh-box', problem]])
  await harness.render(<SshLinkSignIn />)
}
afterEach(() => { harness.cleanup(); dismissNotice(key) })

it('keeps a closed card closed until the link is read as working, then shows the next trouble', async () => {
  await openWindow('notRunning')
  persistentNotices.close(key)
  expect(card()?.deferred).toBe(true)

  await openWindow(undefined)
  await openWindow('notRunning')
  expect(card()?.deferred).toBe(true)

  await openWindow(null)
  await openWindow('notRunning')
  expect(card()?.deferred).toBe(false)
})

it('a different trouble on the same machine shows again after the card was closed, in the same window and after a restart', async () => {
  await openWindow('notRunning')
  persistentNotices.close(key)
  await harness.render(<SshLinkSignIn />)
  expect(card()?.deferred, 'the same trouble drawn again').toBe(true)
  state.problems = new Map([['ssh-box', 'hostKeyChanged']])
  await harness.render(<SshLinkSignIn />)
  expect(card()?.deferred).toBe(false)

  persistentNotices.close(key)
  await openWindow('notRunning')
  expect(card()?.deferred).toBe(false)
})

it.each([['updateFailed', 'error'], ['notRunning', 'error'], ['hostKeyChanged', 'warning'], ['waitingIdle', undefined], ['updating', undefined]] as const)(
  'says by its colour what %s is', async (problem, tier) => {
    await openWindow(problem)
    expect(card()?.tier).toBe(tier)
  })

it('a closed update card stays closed while the same update goes on in other words', async () => {
  await openWindow('waitingIdle')
  persistentNotices.close(key)
  for (const problem of ['confirmationRequired', 'updating'] as const) {
    state.problems = new Map([['ssh-box', problem]])
    await harness.render(<SshLinkSignIn />)
    expect(card()?.deferred, problem).toBe(true)
  }
  state.problems = new Map([['ssh-box', 'updateFailed']])
  await harness.render(<SshLinkSignIn />)
  expect(card()?.deferred).toBe(false)
})

it('a closed failure stays closed through a retry that Gugu starts itself and fails the same way', async () => {
  await openWindow('updateFailed')
  persistentNotices.close(key)
  for (const problem of ['updating', 'updateFailed'] as const) {
    state.problems = new Map([['ssh-box', problem]])
    await harness.render(<SshLinkSignIn />)
    expect(card()?.deferred, problem).toBe(true)
  }
})

it('a retry the person starts puts the closed card back, so a second failure is seen', async () => {
  await openWindow('updateFailed')
  persistentNotices.close(key)
  card()!.action!.onClick() // what the bell row runs
  for (const problem of ['updating', 'updateFailed'] as const) {
    state.problems = new Map([['ssh-box', problem]])
    await harness.render(<SshLinkSignIn />)
    expect(card()?.deferred, problem).toBe(false)
  }
})

it('the same bell row opens the device panel every time, records one entry and brings no card back', async () => {
  vi.mocked(openDeviceRecovery).mockClear()
  await openWindow('notRunning')
  persistentNotices.defer(key)
  const rows = () => readEntries().filter((entry) => entry.key.startsWith(`card:${key}@`)).length
  const before = rows()
  for (const press of [1, 2]) {
    card()!.action!.onClick() // what the bell row runs
    // The panel says the trouble itself while it is open, and stops when it is closed.
    let leave = () => {}
    await act(async () => { leave = showSshStatusInPlace('ssh-box', 'notRunning') })
    await act(async () => { leave() })
    expect(openDeviceRecovery, `press ${press}`).toHaveBeenCalledTimes(press)
    expect(card()?.deferred, `after press ${press}`).toBe(true)
    expect(rows(), `after press ${press}`).toBe(before)
  }
  // Put right, then broken again the same way: a new trouble, on the deck.
  for (const problem of [null, 'notRunning'] as const) {
    state.problems = new Map([['ssh-box', problem]])
    await harness.render(<SshLinkSignIn />)
  }
  expect(card()?.deferred).toBe(false)
})

it('a card closed before its matter was kept stays closed, also once the list was written again', async () => {
  localStorage.setItem('gugu.notices.offDeck.v1', JSON.stringify([[key, `card:${key}@1.1`, null], ['other', 'card:other@1.1', null, null]]))
  vi.resetModules()
  const fresh = Symbol.for('gugu.notice.persistent')
  delete (globalThis as Record<symbol, unknown>)[fresh]
  const { notify, persistentNotices: notices, dismissNotice: dismiss } = await import('@/lib/notices')
  for (const at of [key, 'other']) notify({ key: at, title: 'Box', ongoing: true, matter: 'notRunning' })
  expect(notices.read().map(notice => notice.deferred)).toEqual([true, true])
  dismiss(key); dismiss('other')
})
