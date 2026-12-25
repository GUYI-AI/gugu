import { describe, expect, it } from 'vitest'
import type { AgentInstallationStatus, AgentPayload, SelectedSource } from '@shared/core/agents/agent-payload'
import { installedAgentControl } from './installed-agent-control'

// An update offered for a copy the person installed installs Gugu's own. It is offered only when that copy would then
// run: installing never changes a program the person named.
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
  it('offers the install when nothing was chosen', () => {
    expect(installedAgentControl(agent, reading({ kind: 'auto' }, '/usr/bin/claude'), false).update).toMatchObject({ kind: 'install' })
  })
  it.each([
    ['a command', { kind: 'cli', command: 'reclaude' }, 'cli'],
    ['a pinned copy', { kind: 'pinned', realpath: '/usr/bin/claude' }, '/usr/bin/claude'],
  ] as const)('offers none when %s was chosen', (_label, used, id) => {
    expect(installedAgentControl(agent, reading(used, id), false).update).toBeNull()
  })
})
