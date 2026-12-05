import { describe, expect, it } from 'vitest'
import { AGENT_NAMING_WINDOW_MS, agentNamingUntil } from './agentDefaultName'

const created = Date.parse('2026-12-05T10:00:00.000Z')

describe('agentNamingUntil: a just-created agent reads "Generating name…" until its name arrives', () => {
  it('no name yet is still being named, within the window from its creation', () => {
    expect(agentNamingUntil('', 'claude', new Date(created).toISOString(), created + 1_000)).toBe(created + AGENT_NAMING_WINDOW_MS)
    expect(agentNamingUntil('  ', null, created, created + 1_000)).toBe(created + AGENT_NAMING_WINDOW_MS)
  })

  it('without a creation time nothing is being named, whatever the name', () => {
    expect(agentNamingUntil('', 'claude', undefined, created)).toBeNull()
  })

  it('a real name, or a window that has passed, is shown as it is', () => {
    expect(agentNamingUntil('Release notes', 'claude', created, created + 1_000)).toBeNull()
    expect(agentNamingUntil('', 'claude', created, created + AGENT_NAMING_WINDOW_MS)).toBeNull()
  })
})
