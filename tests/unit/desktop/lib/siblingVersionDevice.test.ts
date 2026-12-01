import { describe, expect, it } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { deviceRelation, otherBuildAgent } from '../../../../packages/core/src/shared/deviceMachines'
import { pickerModel } from '../../../../apps/desktop/src/components/member-picker/memberPickerModel'
import { resolveAgentLocation } from '../../../../apps/desktop/src/lib/agentRunningStatusModels'

// One computer, one account, two builds: 咕咕 Beta is running here, 咕咕 (production) is offline on the same machine.
const device = (id: string, tier: string, current: boolean, machine = 'mac-1', online = current): Device => ({
  device_id: id, label: 'apple-macbook-pro', hostname: 'apple-macbook-pro', platform: 'darwin', status: online ? 'online' : 'offline',
  last_seen_at: '2026-12-01T00:00:00Z', is_online: online, is_current_device: current, machine_id: machine, tier, capabilities: {},
} as Device)
const beta = device('beta-device', 'beta', true)
const production = device('production-device', 'production', false)
const otherMac = device('other-mac', 'production', false, 'mac-2', true)
const devices = [beta, production, otherMac]
const agent = (id: string, deviceId: string): ContactUser => ({ id, type: 'agent', owner_user_id: 'me', device_id: deviceId, display_name: id } as ContactUser)

describe('another version of this computer is not this app', () => {
  it('relates endpoints as current, sibling (same machine, other build) or other', () => {
    expect(deviceRelation(beta, beta)).toBe('current')
    expect(deviceRelation(production, beta)).toBe('sibling')
    expect(deviceRelation(otherMac, beta)).toBe('other')
    expect(deviceRelation(production, null)).toBe('other')
  })

  it('an agent born on the other build of this computer belongs to that build', () => {
    expect(otherBuildAgent({ device_id: 'production-device' }, devices)).toBe(true)
    expect(otherBuildAgent({ device_id: 'beta-device' }, devices)).toBe(false)
    expect(otherBuildAgent({ device_id: 'other-mac' }, devices)).toBe(false)
    expect(otherBuildAgent({ device_id: 'unknown-device' }, devices)).toBe(false)
    expect(otherBuildAgent({ device_id: null }, devices)).toBe(false)
    // The relation is symmetric: from production, Beta's agents are the other build's.
    const fromProduction = devices.map((row) => ({ ...row, is_current_device: row.device_id === 'production-device' }))
    expect(otherBuildAgent({ device_id: 'beta-device' }, fromProduction)).toBe(true)
    expect(otherBuildAgent({ device_id: 'production-device' }, fromProduction)).toBe(false)
  })

  it('member pickers do not offer the other build agents', () => {
    const model = pickerModel({ contacts: [agent('mine', 'beta-device'), agent('left-in-production', 'production-device'), agent('far', 'other-mac')], currentUserId: 'me', devices, live: {}, recentChats: new Map(), now: Date.parse('2026-12-01T00:00:00Z') })
    const offered = new Set(model.sources.flatMap((source) => source.entries.map((entry) => entry.contact.id)))
    expect([...offered].sort()).toEqual(['far', 'mine'])
  })

  it('calls only this endpoint 本机 and names the sibling by its version', () => {
    expect(resolveAgentLocation('beta-device', devices)).toBe('local')
    expect(resolveAgentLocation('production-device', devices)).toEqual({ kind: 'remote', deviceName: expect.any(String) })
    expect(resolveAgentLocation('production-device', devices)).not.toEqual({ kind: 'remote', deviceName: 'apple-macbook-pro' })
  })
})
