import { describe, expect, it } from 'vitest'
import { normalizeDeviceRow, normalizeSessionDigest } from '@gugu/core/cloud/devices'
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@gugu/core/shared/sessionProject'

const device = {
  device_id: 'device-1', label: 'Host', hostname: 'host', platform: 'linux',
  status: 'online', last_seen_at: '2026-11-01T00:00:00Z',
}

const session = { conversationId: 'task-1', title: 'Task' }

describe('device row capabilities', () => {
  it.each([
    { label: 'missing', capabilities: undefined },
    { label: 'null', capabilities: null },
    { label: 'array', capabilities: [] },
    { label: 'string', capabilities: 'host' },
  ])('defaults a $label capabilities payload', ({ capabilities }) => {
    expect(normalizeDeviceRow({ ...device, capabilities }).capabilities).toStrictEqual({
      terminals: [], runtimes: [], host_runtime_capability: 0,
    })
  })

  it('keeps reported host metadata, diagnostics, and connection fields', () => {
    const capabilities = normalizeDeviceRow({ ...device, capabilities: {
      terminals: ['', 'zsh', null, ' '], runtimes: [false, 'acp'], host_runtime_capability: 2,
      app_version: '1.2.3', published_desktop_version: '1.2.2',
      host_kind: 'server', os_name: 'o'.repeat(81), arch: 'a'.repeat(33), home_dir: '/home/test',
      runs_as_root: true, assistant_home: true, assistant_home_setup: 1, task_annotations: 1, attention_events: 1, folder_watch: 1,
      server_confirmed_restart: true,
      server_boot_failures: [{ operation: 'restore', taskId: 'task-1', message: 'blocked' }, { operation: 'bad' }],
      server_update: { state: 'ready', version: '1.3.0', scope: 'account', busy_agents: 0 },
      server_update_outcome: { kind: 'waiting', request: 7, extra: 'ignored' },
      server_disk: { free_bytes: 2, total_bytes: 10 },
      server_rollback: { version: '1.2.0', restored: '1.1.0' },
      remote_protocol: 2, min_client_protocol: 1, connect_via: 'tunnel', tunnel_relay: 'frp',
      tunnel_active_at: '2026-11-01T00:00:00Z',
    } }).capabilities

    expect(capabilities).toStrictEqual({
      terminals: ['zsh', ' '], runtimes: ['acp'], host_runtime_capability: 2,
      app_version: '1.2.3', published_desktop_version: '1.2.2',
      host_kind: 'server', os_name: 'o'.repeat(80), arch: 'a'.repeat(32), home_dir: '/home/test',
      runs_as_root: true, assistant_home: true, assistant_home_setup: 1, task_annotations: 1, attention_events: 1, folder_watch: 1,
      server_confirmed_restart: true,
      server_boot_failures: [{ operation: 'restore', taskId: 'task-1', message: 'blocked' }],
      server_update: { state: 'ready', version: '1.3.0', scope: 'account', busy_agents: 0 },
      server_update_outcome: { kind: 'waiting', request: 7 },
      server_disk: { free_bytes: 2, total_bytes: 10 }, server_rollback: { version: '1.2.0', restored: '1.1.0' },
      remote_protocol: 2, min_client_protocol: 1, connect_via: 'tunnel', tunnel_relay: 'frp',
      tunnel_active_at: '2026-11-01T00:00:00Z',
    })
  })

  it('drops invalid optional values while preserving the legacy version fields', () => {
    const capabilities = normalizeDeviceRow({ ...device, capabilities: {
      terminals: {}, runtimes: 2, host_runtime_capability: Infinity,
      app_version: '', published_desktop_version: '',
      host_kind: 'unrecognized', os_name: '', arch: '', home_dir: '/'.repeat(4097),
      runs_as_root: false, assistant_home: 1, assistant_home_setup: true, task_annotations: 0, attention_events: true, folder_watch: true,
      server_confirmed_restart: false, server_boot_failures: [{ operation: 'missing-fields' }],
      server_update: { state: 'invalid', version: '2' },
      server_update_outcome: { kind: 'waiting', request: '7' },
      server_disk: { free_bytes: 11, total_bytes: 10 }, server_rollback: { version: '', restored: '1' },
      remote_protocol: 0, min_client_protocol: 1.5, connect_via: 'relay', tunnel_relay: 'other',
      tunnel_active_at: 'not-a-date',
    } }).capabilities

    expect(capabilities).toStrictEqual({
      terminals: [], runtimes: [], host_runtime_capability: 0,
      app_version: undefined, published_desktop_version: '',
    })
  })
})

describe('device session digest', () => {
  it('keeps valid entries when neighbors and auxiliary status are malformed', () => {
    expect(normalizeSessionDigest('invalid')).toEqual([])
    expect(normalizeSessionDigest([
      null, 2, { ...session, title: '' }, { title: 'missing key' },
      { ...session, agentStatus: 'needs_approval', status: { unexpected: true } },
    ])).toStrictEqual([{
      ...session, projectId: '', projectName: '', harness: 'unknown', agentStatus: 'needs_approval',
      lastInteractedAt: null, supported: true,
    }])
  })

  it('distinguishes legacy omissions from explicit false flags and an absent agent', () => {
    const [current] = normalizeSessionDigest([{
      ...session, projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, projectName: 'Task home',
      nativeInputVersion: 2, nativeInputIdentity: true, nativeInputSteering: true, runtime: 'pty', harness: 'codex',
      lastInteractedAt: '2026-11-01T00:00:00Z', supported: false, isPinned: false, isPinnedToSidebar: true,
      unseen: false, parentConversationId: 'parent', agentUserId: null,
    }])
    expect(current).toStrictEqual({
      ...session, projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, projectName: '',
      nativeInputVersion: 2, nativeInputIdentity: true, nativeInputSteering: true, runtime: 'pty', harness: 'codex',
      agentStatus: null, lastInteractedAt: '2026-11-01T00:00:00Z', supported: false,
      isPinned: false, isPinnedToSidebar: true, unseen: false, parentConversationId: 'parent', agentUserId: null,
    })
    const [legacy] = normalizeSessionDigest([{
      ...session, projectId: 'project-1', projectName: 'Project', nativeInputVersion: 3,
      nativeInputIdentity: false, nativeInputSteering: 1, runtime: 'bad', isPinned: 'false',
      isPinnedToSidebar: null, unseen: 0, parentConversationId: null,
    }])
    expect(legacy).toStrictEqual({
      ...session, projectId: 'project-1', projectName: 'Project', harness: 'unknown',
      agentStatus: null, lastInteractedAt: null, supported: true,
    })
  })
})
