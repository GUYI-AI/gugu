import { describe, expect, it } from 'vitest'
import type { AgentInstallationStatus, AgentPayload, SelectedSource } from '@shared/core/agents/agent-payload'
import { installedAgentControl } from './installed-agent-control'

// An update offered for a copy Gugu did not install is Gugu's own copy taking over: a `switch`, which the row asks
// about before it installs and chooses it.
const agent = {
  id: 'claude',
  installOptions: [{ method: 'mise', command: 'mise install' }],
  capabilities: { hostDependency: { updates: { kind: 'supported', update: { kind: 'package-manager' } } } },
} as unknown as AgentPayload

function reading(used: SelectedSource, id: string): AgentInstallationStatus {
  return { id: 'claude', used, reading: 'installed', status: 'available', installations: [{
    id, realpath: '/usr/bin/claude', pathEntry: '/usr/bin/claude', isActive: id !== 'cli', manageable: false,
    provenance: { kind: 'npm' }, status: 'available', version: '1.0.0', latestVersion: '1.1.0', updateAvailable: true,
  }] } as unknown as AgentInstallationStatus
}

describe('installedAgentControl', () => {
  it.each([
    ['nothing', { kind: 'auto' }, '/usr/bin/claude', null],
    ['a command', { kind: 'cli', command: 'reclaude' }, 'cli', 'reclaude'],
    ['a pinned copy', { kind: 'pinned', realpath: '/usr/bin/claude' }, '/usr/bin/claude', '/usr/bin/claude'],
  ] as const)('offers a switch when %s was chosen', (_label, used, id, named) => {
    expect(installedAgentControl(agent, reading(used, id), false)).toMatchObject({ update: { kind: 'switch' }, named })
  })
})
