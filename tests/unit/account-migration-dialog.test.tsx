// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  status: vi.fn(), blockers: vi.fn(), quote: vi.fn(), commit: vi.fn(), stop: vi.fn(), resolve: vi.fn(), migrate: vi.fn(),
  devices: [{ device_id: 'remote', label: 'Work Mac' }],
  session: { user: { id: 'human', app_metadata: { gugu_identity_generation: 2, gugu_account_kind: 'team_member' } } },
}))
vi.mock('react-i18next', async importOriginal => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string, args?: Record<string, unknown>) => key + (args?.credits ? ':' + args.credits : '') }) }))
vi.mock('@/i18n', () => ({ formatDate: () => 'December 30' }))
vi.mock('../../apps/desktop/src/features/team/accountMigrationCatalog', () => ({}))
vi.mock('@/platform', () => ({ platform: { getLocalDeviceSelfSnapshot: async () => ({ device_id: 'local' }) } }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: mock.devices }) }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { getSnapshot: () => ({ session: mock.session }), migrateIdentity: mock.migrate } }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({ machineRpc: () => ({ sessionTimeline: { sessionOfAgent: mock.resolve }, sessions: { lifeStop: mock.stop } }) }))
vi.mock('../../apps/desktop/src/features/team/accountMigration', () => ({
  AccountMigrationError: class extends Error {},
  accountMigration: { status: mock.status, blockers: mock.blockers, quote: mock.quote, commit: mock.commit },
}))
vi.mock('../../apps/desktop/src/features/team/TeamPrimitives', () => ({ TeamDialog: ({ children, actions }: { children: ReactNode; actions: ReactNode }) => <div role="dialog">{children}{actions}</div> }))
vi.mock('@/components/ui/Button', () => ({ Button: (props: React.ComponentProps<'button'>) => <button {...props} /> }))
vi.mock('@/components/settings/SettingsPrimitives', () => ({ SettingsGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>, SettingsRow: ({ control }: { control: ReactNode }) => control }))
import { AccountIdentityMigration } from '../../apps/desktop/src/features/team/AccountIdentityMigration'
import type { AuthUser } from '../../apps/desktop/src/store/auth'

const local = { ticket_id: 'local-ticket', state: 'active', device_id: 'local', device_name: 'This Mac', agent_id: 'local-agent', agent_name: 'Local' }
const remote = { ticket_id: 'remote-ticket', state: 'active', device_id: 'remote', device_name: 'Lab Mac', agent_id: 'remote-agent', agent_name: 'Codex' }
const reading = (tickets: unknown[]) => ({ actor_id: 'human', generation: '2', tickets, devices: [{ device_id: 'remote', device_name: 'Lab Mac' }] })
let container: HTMLDivElement, root: Root
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
beforeEach(() => {
  vi.clearAllMocks()
  mock.devices = [{ device_id: 'remote', label: 'Work Mac' }]
  container = document.body.appendChild(document.createElement('div')); root = createRoot(container)
  mock.status.mockResolvedValue({ kind: 'team', can_migrate_back: true, previous_teams: [] })
  mock.quote.mockResolvedValue({ quote_id: 'first', direction: 'leave', personal_credits: '10', refundable_cny: '10' })
  mock.resolve.mockResolvedValue({ sessionId: 'original' }); mock.stop.mockResolvedValue(undefined)
})
afterEach(() => { act(() => root.unmount()); container.remove() })
const click = async (label: string) => {
  const button = [...container.querySelectorAll('button')].find(b => b.textContent === label)
  expect(button, label).toBeTruthy()
  await act(async () => button!.click())
}
const open = async () => {
  const user: AuthUser = { id: 'human', accountKind: 'team_member', email: 'fixture@example.com', nickname: 'Fixture' }
  await act(async () => root.render(<AccountIdentityMigration user={user} />))
  await click('leave')
}
const confirm = () => [...container.querySelectorAll('button')].find(b => b.textContent === 'confirmLeave')!

it('keeps confirmation blocked after a stop receipt until settlement clears, then fetches a fresh quote without auto-migrating', async () => {
  mock.blockers.mockResolvedValueOnce(reading([local, remote]))
    .mockResolvedValueOnce(reading([local, { ...remote, state: 'settling' }]))
    .mockResolvedValueOnce(reading([local]))
  await open()
  expect(confirm().disabled).toBe(true)
  expect(container.textContent).toContain('Work Mac')
  expect(container.textContent).not.toContain('Lab Mac')
  await click('stopOthers')
  expect(mock.resolve).toHaveBeenCalledExactlyOnceWith('remote-agent')
  expect(mock.stop).toHaveBeenCalledExactlyOnceWith('original')
  expect(container.textContent).toContain('settling')
  expect(confirm().disabled).toBe(true)
  expect(mock.quote).toHaveBeenCalledTimes(1)
  expect(mock.migrate).not.toHaveBeenCalled()
  mock.quote.mockResolvedValueOnce({ quote_id: 'fresh', direction: 'leave', personal_credits: '9.5', refundable_cny: '9.5' })
  await click('checkSettlement')
  expect(mock.blockers).toHaveBeenCalledTimes(3)
  expect(mock.quote).toHaveBeenCalledTimes(2)
  expect(container.textContent).toContain('returnWithoutMembership:9.50')
  expect(confirm().disabled).toBe(false)
  expect(mock.migrate).not.toHaveBeenCalled()
})

it('shows a failed stop and keeps migration blocked while the remote ticket remains live', async () => {
  mock.blockers.mockResolvedValue(reading([remote]))
  mock.stop.mockRejectedValueOnce(Error('offline'))
  await open(); await click('stopOthers')
  expect(container.textContent).toContain('stopFailed')
  expect(confirm().disabled).toBe(true)
  expect(mock.migrate).not.toHaveBeenCalled()
})

it('does not mistake a stop acknowledgement for a released ticket, or keep that acknowledgement across a fresh check', async () => {
  mock.blockers.mockResolvedValue(reading([remote]))
  await open(); await click('stopOthers')
  expect(container.textContent).toContain('stopRequested')
  expect(container.textContent).toContain('stopPending')
  expect(confirm().disabled).toBe(true)
  expect(mock.migrate).not.toHaveBeenCalled()
  await click('checkSettlement')
  expect(container.textContent).toContain('notStopped')
  expect(container.textContent).not.toContain('stopRequested')
  expect(confirm().disabled).toBe(true)
})

it('refreshes the amount when someone stops the remote agent directly on that computer', async () => {
  mock.blockers.mockResolvedValueOnce(reading([remote])).mockResolvedValueOnce(reading([]))
  await open()
  mock.quote.mockResolvedValueOnce({ quote_id: 'fresh', direction: 'leave', personal_credits: '8', refundable_cny: '8' })
  await click('checkSettlement')
  expect(container.textContent).toContain('returnWithoutMembership:8.00')
  expect(confirm().disabled).toBe(false)
  expect(mock.stop).not.toHaveBeenCalled()
})

it('allows cancelling a pending read and ignores its reply after reopening', async () => {
  let finish!: (value: unknown) => void
  mock.blockers.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await open(); await click('cancel')
  expect(container.querySelector('[role=dialog]')).toBeNull()
  mock.blockers.mockResolvedValueOnce(reading([]))
  await click('leave')
  expect(confirm().disabled).toBe(false)
  await act(async () => finish(reading([remote])))
  expect(confirm().disabled).toBe(false)
  expect(container.textContent).not.toContain('activeElsewhere')
})

it('uses current device-list names in instructions and stop errors, with the server name only when the device is gone', async () => {
  mock.blockers.mockResolvedValue(reading([remote]))
  mock.stop.mockRejectedValueOnce(Error('offline'))
  await open(); await click('stopOthers')
  expect(container.querySelector('.gg-team-migration-agents')?.textContent).toContain('Work Mac')
  expect(container.textContent).not.toContain('Lab Mac')
  mock.devices = []
  await click('checkSettlement')
  expect(container.querySelector('.gg-team-migration-agents')?.textContent).toContain('Lab Mac')
})
