import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { DevicesProvider } from '@/store/devices'
import { devicesModel } from '@/store/devicesCache'
import { useDevicesStore } from '@/store/devicesContext'
import { ContactsProvider } from '@/store/contacts'
import { useContactList, useContactsStore } from '@/store/contactsContext'
import { App } from '@renderer/App'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

// The session page is a second React root beside the shell's. Only its root component is under test: what it draws
// is replaced by one reader of the device list and one of the contacts.
const { passthrough, nothing } = vi.hoisted(() => ({
  passthrough: ({ children }: { children: ReactNode }) => children,
  nothing: () => null,
}))
function Machines() {
  return <p data-testid="session-page-machines">{useDevicesStore().devices.map((device) => device.label).join()}</p>
}
function Contacts() {
  const names = (contacts: { display_name: string }[]) => contacts.map((contact) => contact.display_name).join()
  return <p data-testid="session-page-contacts">{names(useContactList())}|{names(useContactsStore().contacts)}</p>
}
vi.mock('@renderer/app/workspace', () => ({ Workspace: () => <><Machines /><Contacts /></>, WorkspacePageModal: nothing }))
vi.mock('@renderer/app/app-menu-events', async (original) => ({ ...await original<object>(), AppMenuEvents: nothing }))
vi.mock('@renderer/app/aux-window-host', async (original) => ({ ...await original<object>(), AuxWindowHost: nothing }))
vi.mock('@renderer/features/apps/app-view-layer', async (original) => ({ ...await original<object>(), AppViewLayer: nothing }))
vi.mock('@renderer/features/apps/installed/HarnessUpdateNotices', async (original) => ({ ...await original<object>(), HarnessUpdateNotices: nothing }))
vi.mock('@/components/SessionModalHost', async (original) => ({ ...await original<object>(), SessionModalHost: nothing }))
vi.mock('@renderer/features/integrations/integrations-provider', async (original) => ({ ...await original<object>(), IntegrationsProvider: passthrough }))
vi.mock('@renderer/lib/providers/github-context-provider', async (original) => ({ ...await original<object>(), GithubContextProvider: passthrough }))
vi.mock('@renderer/lib/pty/pty-pool-provider', async (original) => ({ ...await original<object>(), TerminalPoolProvider: passthrough }))

it("reads the shell's machines in the session page's own React root", async () => {
  const shell = createReactHarness()
  const page = createReactHarness()
  try {
    await renderWithAppProviders(shell, <DevicesProvider><span /></DevicesProvider>, { auth: { id: 'two-roots' } })
    devicesModel.set([], [{ device_id: 'mac', label: 'Mac', hostname: 'mac', is_current_device: true, is_online: true,
      last_seen_at: new Date().toISOString(), platform: 'darwin', capabilities: {} } as unknown as Device])
    await page.render(<App />)
    const machines = () => page.container.querySelector('[data-testid="session-page-machines"]')?.textContent
    await until("the session page lists the shell's machine", () => machines() === 'Mac')
    expect(machines()).toBe('Mac')
  } finally {
    await page.cleanup()
    await shell.cleanup()
  }
})

it("reads the shell's contacts in the session page's own React root", async () => {
  const shell = createReactHarness()
  const page = createReactHarness()
  try {
    await renderWithAppProviders(shell, <ContactsProvider><span /></ContactsProvider>, {
      auth: { id: 'two-roots' },
      contacts: { contacts: [{ id: 'bot', type: 'agent', display_name: 'Archie', owner_user_id: 'two-roots' } as unknown as ContactUser] },
    })
    await page.render(<App />)
    const contacts = () => page.container.querySelector('[data-testid="session-page-contacts"]')?.textContent
    await until("the session page lists the shell's contact", () => contacts() === 'Archie|Archie')
    expect(contacts()).toBe('Archie|Archie')
  } finally {
    await page.cleanup()
    await shell.cleanup()
  }
})
