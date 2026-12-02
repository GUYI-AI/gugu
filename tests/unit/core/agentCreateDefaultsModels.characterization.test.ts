import { expect, it } from 'vitest'
import {
  AGENT_CREATE_DEFAULTS_KEY,
  EMPTY_AGENT_CREATE_DEFAULTS,
  parseAgentCreateDefaults,
} from '@gugu/core/shared/ui/agentCreateDefaultsModels'

const stored = (row: unknown) => ({ [AGENT_CREATE_DEFAULTS_KEY]: row })

it('uses the shared empty defaults for absent and malformed settings sections', () => {
  for (const value of [
    undefined, null, false, 'preferences', [], {},
    stored(null), stored(5), stored([]), stored('old'),
  ]) expect(parseAgentCreateDefaults(value)).toBe(EMPTY_AGENT_CREATE_DEFAULTS)
})

it('keeps the device, chat and project namespaces distinct without filling missing preferences', () => {
  const parsed = parseAgentCreateDefaults(stored({
    device_id: '  selected-device  ',
    project_by_device: { shared: 'project', '': 'ignored', empty: '\t', number: 4 },
    project_by_chat: {
      shared: { device_id: 'chat-device', project_id: '  chat-project  ' },
      emptyDevice: { device_id: ' ', project_id: 'project' },
      missingProject: { device_id: 'device' },
      malformed: null,
      '': { device_id: 'device', project_id: 'ignored' },
    },
    machine_by_project: { shared: 'project-device', '': 'ignored', empty: '', number: 0 },
    ignored: 'future field',
  }))

  expect(parsed).toEqual({
    deviceId: '  selected-device  ',
    projectByDevice: { shared: 'project' },
    projectByChat: { shared: { deviceId: 'chat-device', projectId: '  chat-project  ' } },
    machineByProject: { shared: 'project-device' },
  })
})

it('ignores malformed map containers independently and never guesses a device', () => {
  const parsed = parseAgentCreateDefaults(stored({
    device_id: ' ',
    project_by_device: ['guessed-device'],
    project_by_chat: 'invalid',
    machine_by_project: { valid: 'project-device' },
  }))

  expect(parsed).toEqual({
    deviceId: null, projectByDevice: {}, projectByChat: {}, machineByProject: { valid: 'project-device' },
  })
  expect(parseAgentCreateDefaults(stored({ machine_by_project: [] }))).toEqual(EMPTY_AGENT_CREATE_DEFAULTS)
})
