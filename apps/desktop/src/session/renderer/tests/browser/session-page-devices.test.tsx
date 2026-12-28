import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { DevicesProvider } from '@/store/devices'
import { devicesModel } from '@/store/devicesCache'
import { useDevicesStore } from '@/store/devicesContext'
import { App } from '@renderer/App'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'

// The session page is a second React root beside the shell's. Only its root component is under test: what it draws
// is replaced by one reader of the device list.
const { passthrough, nothing } = vi.hoisted(() => ({
  passthrough: ({ children }: { children: ReactNode }) => children,
  nothing: () => null,
}))
function Machines() {
  return <p data-testid="session-page-machines">{useDevicesStore().devices.map((device) => device.label).join()}</p>
}
vi.mock('@renderer/app/workspace', () => ({ Workspace: () => <Machines />, WorkspacePageModal: nothing }))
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
    await until("the session page lists the shell's machine", () => page.container.textContent === 'Mac')
    expect(page.container.textContent).toBe('Mac')
  } finally {
    await page.cleanup()
    await shell.cleanup()
  }
})
