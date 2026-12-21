// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { createReactHarness, device } from '../../../support/testHarness'
import { createSshAutoUpgrader } from '../../../../apps/desktop/electron/server/ssh-install/auto-upgrade'
import { InstallRun } from '../../../../apps/desktop/electron/server/ssh-install/runner'
import type { ServerSshInstallFailure } from '../../../../apps/desktop/shared/server-ssh-install'
import { applyUpgradeEvent } from '@/lib/sshLinkChannel'
import { NoticeHost } from '@/components/NoticeHost'
import { SshLinkSignIn } from '@/components/SshLinkSignIn'

const host = device('legacy', [], { label: 'Remote' })
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [host] }) }))

it('carries the reinstall outcome through the upgrade event to the machine notice', async () => {
  const harness = createReactHarness()
  const report = async (failure: ServerSshInstallFailure) => {
    const upgrade = createSshAutoUpgrader({
      run: async () => ({ ...new InstallRun('upgrade', 'remote', vi.fn()).snapshot(), finished: true, failure }),
      emit: applyUpgradeEvent,
    })
    await act(async () => { upgrade.request(host.device_id) })
  }
  const guide = () => document.querySelector('[data-testid=add-server-self-hosting-guide]')
  const retry = () => document.querySelector('[data-testid=ssh-link-upgrade-retry]')
  const command = () => document.querySelector('[data-testid=ssh-link-reinstall-command]')
  try {
    await harness.render(<><NoticeHost /><SshLinkSignIn /></>)
    await report({ step: 'detect', reason: 'noDownloadSite' })
    expect(guide()).toBeTruthy()
    expect(document.body.textContent).toContain('GUGU_SERVER_DOWNLOAD_BASE')
    expect(command()).toBeNull()
    expect(retry()).toBeNull()
    await report({ step: 'detect', reason: 'serverTooOld', detail: 'curl from my site' })
    expect(command()?.textContent).toContain('curl from my site')
    expect(guide()).toBeNull()
    expect(retry()).toBeNull()
    await report({ step: 'download', reason: 'timeout' })
    expect(retry()).toBeTruthy()
    expect(guide()).toBeNull()
    expect(command()).toBeNull()
  } finally {
    harness.cleanup()
    applyUpgradeEvent({ deviceId: host.device_id, phase: 'done' })
  }
})
