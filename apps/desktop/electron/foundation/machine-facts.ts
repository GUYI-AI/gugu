import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import type { DeviceActionsCapability, DeviceActionsReadFailure } from '@gugu/core/shared/deviceActions'

/** The whole machine record, including selections saved by older versions. */
export type HostDependencies = {
  selections: Record<string, unknown>
  installRecords: Record<string, unknown>
  customs: Record<string, unknown>
}

export type MachineFacts = {
  hostDependencies: Partial<HostDependencies>
  deviceActions: DeviceActionsCapability | DeviceActionsReadFailure | null
}

export const HOST_DEPENDENCIES_FILE = 'host-dependencies.json'
export const machineChanges = new EventEmitter<{
  dependenciesWritten: []
  facts: [previous: MachineFacts, next: MachineFacts]
}>()

/** Only a missing file admits adoption. A malformed record must be reported. */
export function readMachineFile<T>(path: string): Partial<T> | undefined {
  let text: string
  try { text = readFileSync(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const value = JSON.parse(text) as Partial<T>
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid machine record: ${path}`)
  return value
}

// Installed only by the desktop-account entry, before main (and any session code) loads.
let current: MachineFacts | undefined

export function desktopAccountFacts(): MachineFacts | undefined {
  if (!current && process.env.GUGU_SERVER_MODE === '1' && process.env.GUGU_DEVICE_KIND === 'desktop') {
    throw new Error('desktop-account: missing machine facts')
  }
  return current
}

export function replaceMachineFacts(input: unknown): void {
  const facts = input as MachineFacts
  const actions = facts?.deviceActions
  if (!facts?.hostDependencies || typeof facts.hostDependencies !== 'object' || Array.isArray(facts.hostDependencies)
    || (actions !== null && (typeof actions?.v !== 'number'
      || !('actions' in actions && Array.isArray(actions.actions) || typeof actions.read_error === 'string')))) {
    throw new Error('desktop-account: invalid machine facts')
  }
  const previous = current
  current = facts
  if (previous) machineChanges.emit('facts', previous, facts)
}
