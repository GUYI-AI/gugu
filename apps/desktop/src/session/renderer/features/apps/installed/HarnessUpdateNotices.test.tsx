// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../../../../../../tests/support/testHarness'

// A Gugu-installed agent program in use with a newer version: a notice in the bell whose 「更新」 runs the installed list's
// update; one notice per agent that follows the operation (updating, failed); taken back once that update is no longer
// offered. A copy the person installed: none.
const h = vi.hoisted(() => ({
  rows: [] as { agent: unknown; reading: unknown }[],
  notices: [] as { key: string; ongoing?: boolean; tier?: string; waiting?: boolean; description?: string; title: () => string; action?: { label: () => string; onClick: () => void } }[],
  busy: new Set<string>(),
  failures: new Map<string, { message: string }>(),
  dismissed: [] as string[],
  withdrawn: [] as string[],
  statuses: 'value' as 'value' | 'loading',
  updateAsync: vi.fn(async () => ({ success: true, data: null })),
  installAsync: vi.fn(async () => ({ success: true, data: null })),
}))

vi.mock('@/lib/notices', () => ({
  notify: (notice: (typeof h.notices)[number]) => h.notices.push(notice),
  dismissNotice: (key: string) => h.dismissed.push(key),
  withdrawNotice: (key: string) => h.withdrawn.push(key),
}))
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, values?: Record<string, unknown>) => `${key}${values ? ' ' + JSON.stringify(values) : ''}`,
}))
vi.mock('@renderer/features/apps/panel/installed-agent-rows', () => ({
  useInstalledAgentRows: () => ({
    rows: h.rows,
    operations: { updateAsync: h.updateAsync, installAsync: h.installAsync, reading: { state: h.statuses } },
    busy: h.busy,
  }),
}))
vi.mock('@renderer/lib/stores/use-agent-installation-statuses', () => ({
  agentOperationNoticeKey: (id: string) => `agent-operation:${id}`,
  useAgentOperationFailures: () => h.failures,
}))

const { HarnessUpdateNotices } = await import('./HarnessUpdateNotices')

/** The harnesses whose own updater Gugu turns off (`selfUpdate`): each keeps its managed copy current through this notice. */
const SELF_UPDATE_OFF = ['agy', 'claude', 'codex', 'copilot', 'opencode', 'pi', 'qwen', 'kilocode', 'mimocode']

function installation(over: Record<string, unknown>) {
  return { id: 'i', version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true, isActive: true, status: 'available', manageable: true,
    provenance: { kind: 'mise', ours: true }, ...over }
}
function row(id: string, installations: unknown[]) {
  const agent = {
    id, name: id.toUpperCase(),
    installOptions: [{ method: 'mise', command: 'mise install', updateCommand: 'mise upgrade' }],
    capabilities: { hostDependency: { updates: { kind: 'supported', update: { kind: 'package-manager' } } } },
  }
  return { agent, reading: { id, installations, reading: 'detected', status: 'ready', updateAvailable: true } }
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  harness = createReactHarness()
  h.notices.length = 0
  h.dismissed.length = 0
  h.withdrawn.length = 0
  h.statuses = 'value'
  h.updateAsync.mockClear()
  h.installAsync.mockClear()
  h.busy = new Set()
  h.failures = new Map()
})
afterEach(() => harness.cleanup())

const render = async () => { await harness.render(<HarnessUpdateNotices />) }

describe('harness update notices', () => {
  it.each(SELF_UPDATE_OFF)('%s: Gugu’s copy in use with a newer version gets a notice whose 「更新」 runs the update', async (id) => {
    h.rows = [row(id, [installation({})])]
    await render()
    expect(h.notices.map(({ key, ongoing, title }) => ({ key, ongoing, title: title() }))).toEqual([
      { key: `agent-operation:${id}`, ongoing: true, title: `agentsPage.updateNotice {"name":"${id.toUpperCase()}","version":"1.1.0"}` },
    ])
    expect(h.notices[0]!.action!.label()).toBe('agentsPage.updateAction')
    await act(async () => { h.notices[0]!.action!.onClick() })
    expect(h.updateAsync).toHaveBeenCalledWith({ id, method: 'mise', registry: undefined })
  })

  it('one notice per agent: re-renders keep it, a newer version re-words it, the update done takes it back', async () => {
    h.rows = [row('pi', [installation({})])]
    await render()
    await render()
    expect(h.notices.map((notice) => notice.key)).toEqual(['agent-operation:pi'])
    h.rows = [row('pi', [installation({ latestVersion: '1.2.0' })])]
    await render()
    expect(h.dismissed).toEqual([])
    expect(h.notices.map((notice) => [notice.key, notice.title()])).toEqual([
      ['agent-operation:pi', 'agentsPage.updateNotice {"name":"PI","version":"1.1.0"}'],
      ['agent-operation:pi', 'agentsPage.updateNotice {"name":"PI","version":"1.2.0"}'],
    ])
    h.rows = [row('pi', [installation({ version: '1.2.0', latestVersion: '1.2.0', updateAvailable: false })])]
    await render()
    expect(h.dismissed).toEqual(['agent-operation:pi'])
  })

  it('while it updates the notice says so at once, with no button; a failure takes its place with 「更新」 to retry', async () => {
    h.rows = [row('codex', [installation({})]), row('copilot', [installation({})])]
    await render()
    h.busy = new Set(['codex', 'copilot'])
    await render()
    const updating = h.notices.slice(2)
    expect(updating.map(({ key, waiting, action, title }) => ({ key, waiting, action, title: title() }))).toEqual([
      { key: 'agent-operation:codex', waiting: true, action: undefined, title: 'agentsPage.updatingNotice {"name":"CODEX","version":"1.1.0"}' },
      { key: 'agent-operation:copilot', waiting: true, action: undefined, title: 'agentsPage.updatingNotice {"name":"COPILOT","version":"1.1.0"}' },
    ])
    h.busy = new Set(['copilot'])
    h.failures = new Map([['codex', { message: 'npm exited with 1' }]])
    await render()
    const failed = h.notices.at(-1)!
    expect({ key: failed.key, tier: failed.tier, description: failed.description, title: failed.title() }).toEqual({
      key: 'agent-operation:codex', tier: 'error', description: 'npm exited with 1', title: 'agentsPage.updateFailedTitle {"name":"CODEX"}',
    })
    await act(async () => { failed.action!.onClick() })
    expect(h.updateAsync).toHaveBeenCalledWith({ id: 'codex', method: 'mise', registry: undefined })
    expect(h.notices).toHaveLength(5)
  })

  it('a copy the person installed themselves gets no notice', async () => {
    h.rows = [row('codex', [installation({ provenance: { kind: 'npm', ours: false }, manageable: false })])]
    await render()
    expect(h.notices).toEqual([])
  })

  // What an account switch looks like from here: the statuses are reset and each row carries the agent's own payload.
  it('statuses not read say nothing: the card leaves the screen and a closed one stays closed', async () => {
    h.rows = [row('codex', [installation({})])]
    await render()
    h.statuses = 'loading'
    h.rows = [row('codex', [])]
    await render()
    expect(h.withdrawn).toEqual(['agent-operation:codex'])
    expect(h.dismissed).toEqual([])
  })

  it('read and on the latest release: the update is over, said once, even with no card of this run', async () => {
    h.rows = [row('codex', [installation({ version: '1.1.0', updateAvailable: false })])]
    await render()
    await render()
    expect(h.dismissed).toEqual(['agent-operation:codex'])
  })

  it('a latest release not known yet is not 「up to date」', async () => {
    h.rows = [row('codex', [installation({ latestVersion: null, updateAvailable: false })])]
    await render()
    expect(h.dismissed).toEqual([])
  })
})
