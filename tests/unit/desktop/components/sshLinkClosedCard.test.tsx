// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createReactHarness, device } from '../../../support/testHarness'
import type { SshLinkFailure } from '../../../../apps/desktop/shared/ssh-link'
import { SshLinkSignIn } from '@/components/SshLinkSignIn'
import { dismissNotice, persistentNotices } from '@/lib/notices'

// A closed 「connection」 card for an SSH machine, when the trouble ended while no card was up (another account was shown,
// the app was closed): the next trouble shows again. A window that has not read the link yet knows nothing about it.
const state = vi.hoisted(() => ({ problems: new Map<string, string | null>() }))
const host = device('ssh-box', [], { label: 'Box' })
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [host] }) }))
vi.mock('@/hooks/useSshLinkProblems', () => {
  const machines = new Set(['ssh-box'])
  return { useSshLinkProblems: () => state.problems, useSshMachineIds: () => machines }
})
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
