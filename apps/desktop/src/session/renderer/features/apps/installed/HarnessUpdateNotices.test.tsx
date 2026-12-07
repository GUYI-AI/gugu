// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../../../../../../tests/support/testHarness'

// A Gugu-installed agent program in use with a newer version: a notice in the bell whose 「更新」 runs the installed list's
// update; one notice per version; taken back once that update is no longer offered. A copy the person installed: none.
const h = vi.hoisted(() => ({
  rows: [] as { agent: unknown; reading: unknown }[],
  notices: [] as { key: string; ongoing?: boolean; title: () => string; action?: { label: () => string; onClick: () => void } }[],
  dismissed: [] as string[],
  updateAsync: vi.fn(async () => ({ success: true, data: null })),
  installAsync: vi.fn(async () => ({ success: true, data: null })),
}))

vi.mock('@/lib/notices', () => ({
  notify: (notice: (typeof h.notices)[number]) => h.notices.push(notice),
  dismissNotice: (key: string) => h.dismissed.push(key),
}))
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, values?: Record<string, unknown>) => `${key}${values ? ' ' + JSON.stringify(values) : ''}`,
}))
vi.mock('@renderer/features/apps/panel/installed-agent-rows', () => ({
  useInstalledAgentRows: () => ({
    rows: h.rows,
    operations: { updateAsync: h.updateAsync, installAsync: h.installAsync },
    busy: new Set<string>(),
  }),
}))

const { HarnessUpdateNotices } = await import('./HarnessUpdateNotices')

/** The harnesses whose own updater Gugu turns off (`selfUpdate`): each keeps its managed copy current through this notice. */
const SELF_UPDATE_OFF = ['agy', 'claude', 'codex', 'copilot', 'opencode', 'pi', 'qwen', 'kilocode', 'mimocode']

function installation(over: Record<string, unknown>) {
  return { id: 'i', version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true, isActive: true, status: 'available', manageable: true,
    provenance: { kind: 'mise', ours: true }, ...over }
}
function row(id: string, installations: unknown[], programs?: unknown[]) {
  const agent = {
    id, name: id.toUpperCase(),
    installOptions: [{ method: 'mise', command: 'mise install', updateCommand: 'mise upgrade' }],
    capabilities: { hostDependency: { updates: { kind: 'supported', update: { kind: 'package-manager' } } } },
  }
  return { agent, reading: { id, installations, reading: 'detected', status: 'ready', updateAvailable: true, ...(programs ? { programs } : {}) } }
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  h.notices.length = 0
  h.dismissed.length = 0
  h.updateAsync.mockClear()
  h.installAsync.mockClear()
})
afterEach(() => harness.cleanup())

const render = async () => { await harness.render(<HarnessUpdateNotices />) }

describe('harness update notices', () => {
  it.each(SELF_UPDATE_OFF)('%s: Gugu’s copy in use with a newer version gets a notice whose 「更新」 runs the update', async (id) => {
    h.rows = [row(id, [installation({})])]
    await render()
    expect(h.notices.map(({ key, ongoing, title }) => ({ key, ongoing, title: title() }))).toEqual([
      { key: `harness-update:${id}@1.1.0`, ongoing: true, title: `agentsPage.updateNotice {"name":"${id.toUpperCase()}","version":"1.1.0"}` },
    ])
    expect(h.notices[0]!.action!.label()).toBe('agentsPage.updateAction')
    await act(async () => { h.notices[0]!.action!.onClick() })
    expect(h.updateAsync).toHaveBeenCalledWith({ id, method: 'mise', registry: undefined })
  })

  it('one notice per version: re-renders keep it, a newer version replaces it, the update done takes it back', async () => {
    h.rows = [row('pi', [installation({})])]
    await render()
    await render()
    expect(h.notices.map((notice) => notice.key)).toEqual(['harness-update:pi@1.1.0'])
    h.rows = [row('pi', [installation({ latestVersion: '1.2.0' })])]
    await render()
    expect(h.dismissed).toEqual(['harness-update:pi@1.1.0'])
    expect(h.notices.map((notice) => notice.key)).toEqual(['harness-update:pi@1.1.0', 'harness-update:pi@1.2.0'])
    h.rows = [row('pi', [installation({ version: '1.2.0', latestVersion: '1.2.0', updateAvailable: false })])]
    await render()
    expect(h.dismissed).toEqual(['harness-update:pi@1.1.0', 'harness-update:pi@1.2.0'])
  })

  it('a companion program’s version (the agy CLI beside agy_acp_server) is part of the notice', async () => {
    h.rows = [row('antigravity', [installation({ updateAvailable: false, latestVersion: '1.0.0' })], [
      { dependencyId: 'antigravity', managedUpdateAvailable: false, managedLatestVersion: null },
      { dependencyId: 'antigravity-cli', managedUpdateAvailable: true, managedLatestVersion: '1.5.25' },
    ])]
    await render()
    expect(h.notices.map(({ key, title }) => ({ key, title: title() }))).toEqual([
      { key: 'harness-update:antigravity@1.5.25', title: 'agentsPage.updateNotice {"name":"ANTIGRAVITY","version":"1.5.25"}' },
    ])
    await act(async () => { h.notices[0]!.action!.onClick() })
    expect(h.updateAsync).toHaveBeenCalledWith({ id: 'antigravity', method: 'mise', registry: undefined })
  })

  it('a copy the person installed themselves gets no notice', async () => {
    h.rows = [row('codex', [installation({ provenance: { kind: 'npm', ours: false }, manageable: false })])]
    await render()
    expect(h.notices).toEqual([])
  })
})
