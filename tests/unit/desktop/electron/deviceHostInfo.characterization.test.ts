import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  parseServerUpdateState,
  resolveDeviceHostInfo,
  SERVER_UPDATE_STATE_FILE,
  SUPERVISOR_HEALTH_FILE,
  type DeviceKind,
} from '../../../../packages/core/src/cloud/deviceHostInfo'
import { SERVER_ACTIVITY_STALE_MS } from '../../../../packages/core/src/cloud/serverMachineHealth'
import { SERVER_CONNECT_VIA_FILE } from '../../../../packages/core/src/cloud/serverConnectVia'

const nowMs = 6_000_000
const hostHome = '/fixture/server'
const accountHome = '/fixture/account'
const updatePath = join(hostHome, 'data', SERVER_UPDATE_STATE_FILE)
const healthPath = join(hostHome, 'data', SUPERVISOR_HEALTH_FILE)
const activityPath = join(accountHome, 'activity.json')
const connectViaPath = join(accountHome, SERVER_CONNECT_VIA_FILE)

describe('server update state', () => {
  const ready = JSON.stringify({ state: 'ready', version: '1.0.1', at: nowMs })
  const update = { state: 'ready', version: '1.0.1' }

  it('includes a recent count of zero and preserves the update when the activity record is malformed', () => {
    expect(parseServerUpdateState(ready, nowMs, JSON.stringify({ at: nowMs, busyAgents: 0 }))).toEqual({
      ...update, busy_agents: 0,
    })
    expect(parseServerUpdateState(ready, nowMs, 'invalid JSON')).toEqual(update)
  })

  it.each([
    { at: nowMs + 1, busyAgents: 2 },
    { at: nowMs - SERVER_ACTIVITY_STALE_MS, busyAgents: 2 },
    { at: nowMs - 1, busyAgents: -1 },
    { at: nowMs - 1, busyAgents: 1.5 },
  ])('keeps a ready update without the unusable activity count %o', activity => {
    expect(parseServerUpdateState(ready, nowMs, JSON.stringify(activity))).toEqual(update)
  })

  it('projects both stored boot failure forms with the same reason', () => {
    const failed = { state: 'failed', version: '1.0.1', at: nowMs }
    for (const label of [{ cause: 'boot' }, { reason: 'boot-failed' }]) {
      expect(parseServerUpdateState(JSON.stringify({ ...failed, ...label }), nowMs)).toEqual({
        state: 'failed', version: '1.0.1', reason: 'boot-failed',
      })
    }
  })
})

function resolveFixture(files: Map<string, string>, overrides: NodeJS.ProcessEnv = {}, kind: DeviceKind = 'server') {
  const readText = vi.fn((path: string) => files.get(path) ?? null)
  const statfs = vi.fn(() => ({ bavail: 3n, blocks: 10n, bsize: 4096n }))
  const info = resolveDeviceHostInfo(kind, {
    GUGU_SERVER_MODE: '1',
    GUGU_SERVER_HOME: hostHome,
    GUGU_TASK_HOST_USER_DATA: accountHome,
    GUGU_APP_VERSION: '1.0.0',
    ...overrides,
  }, {
    platform: () => 'linux',
    arch: () => 'arm64',
    release: () => 'fixture-device-host-info',
    uid: () => 0,
    homedir: () => '/fixture/home',
    nowMs: () => nowMs,
    readText,
    statfs,
    tunnelRelayUp: () => true,
    tunnelActiveAt: () => '2026-01-01T00:00:00.000Z',
  })
  return { info, readText, statfs }
}

describe('server capability projection', () => {
  const bootFailure = { operation: 'recover', taskId: 'fixture-task', message: 'fixture failure' }

  it('skips a ready update for the running version and keeps the rollback, outcome and live diagnostics', () => {
    const { info, readText, statfs } = resolveFixture(new Map([
      [updatePath, JSON.stringify({
        state: 'ready', version: '1.0.0', at: nowMs,
        lastOutcome: { kind: 'rolledBack', bad: '1.0.1', back: '1.0.0', at: nowMs, request: 123 },
      })],
      [healthPath, JSON.stringify({ confirmedRestart: true, at: nowMs - 1 })],
      [activityPath, JSON.stringify({ at: nowMs, busyAgents: 0, bootFailures: [bootFailure] })],
      [connectViaPath, JSON.stringify({ via: 'ssh', at: '2026-01-01T00:00:00.000Z' })],
    ]))
    expect(info).not.toHaveProperty('server_update')
    expect(info).toMatchObject({
      host_kind: 'server',
      runs_as_root: true,
      assistant_home_setup: 1,
      server_rollback: { version: '1.0.1', restored: '1.0.0' },
      server_update_outcome: { kind: 'rolledBack', request: 123 },
      server_confirmed_restart: true,
      server_boot_failures: [bootFailure],
      server_disk: { free_bytes: 12288, total_bytes: 40960 },
      connect_via: 'ssh',
      tunnel_relay: 'frp',
      tunnel_active_at: '2026-01-01T00:00:00.000Z',
    })
    expect(readText.mock.calls.map(([path]) => path).filter(path => path.startsWith('/fixture/'))).toEqual([
      updatePath, activityPath, healthPath, connectViaPath,
    ])
    expect(statfs).toHaveBeenCalledExactlyOnceWith(hostHome)
  })

  it('keeps the disk and relay diagnostics when the health record is malformed', () => {
    const { info } = resolveFixture(new Map([
      [healthPath, 'invalid JSON'],
      [activityPath, JSON.stringify({ bootFailures: [bootFailure] })],
    ]), { GUGU_CLOUD_COMPUTER: '1' })
    expect(info).not.toHaveProperty('server_confirmed_restart')
    expect(info).not.toHaveProperty('server_boot_failures')
    expect(info).not.toHaveProperty('assistant_home_setup')
    expect(info).toMatchObject({
      assistant_home: true,
      server_disk: { free_bytes: 12288, total_bytes: 40960 },
      tunnel_relay: 'frp',
    })
  })

  it('does not read server files or disk usage for a desktop', () => {
    const { info, readText, statfs } = resolveFixture(new Map(), { GUGU_SERVER_MODE: undefined }, 'desktop')
    expect(info.host_kind).toBe('desktop')
    expect(info).not.toHaveProperty('runs_as_root')
    expect(info).not.toHaveProperty('tunnel_relay')
    expect(readText.mock.calls.every(([path]) => !path.startsWith('/fixture/'))).toBe(true)
    expect(statfs).not.toHaveBeenCalled()
  })

  // The kind is what the entry declared, not read from the environment: the desktop's account process runs on the server
  // entry (GUGU_SERVER_MODE=1) and is a desktop.
  it('takes the device kind as declared, whatever the environment says', () => {
    const { info, statfs } = resolveFixture(new Map(), {}, 'desktop')
    expect(info.host_kind).toBe('desktop')
    expect(info).not.toHaveProperty('runs_as_root')
    expect(statfs).not.toHaveBeenCalled()
  })
})
