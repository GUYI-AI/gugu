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
