import type { CommandItem } from '@gugu/session-ui/react/components'
import type { SessionpageAdvertisedCommand } from '@gugu/session-core/session-record/contract'
import { clientSlashCommand } from '@gugu/session-core/acp/commands'
import type { CreationSkill } from './create-skills'

type CommandReadValue = { advertised?: SessionpageAdvertisedCommand[] };
type CommandReading = { state: 'unknown' } | { state: 'error'; error: Error }
  | { state: 'value'; value: CommandReadValue; error: Error | null };

export async function readMobileSlashCommands(
  read: () => Promise<{ advertisedCommands?: SessionpageAdvertisedCommand[] }>, warn: () => void,
): Promise<CommandReadValue> {
  try {
    return { advertised: (await read()).advertisedCommands }
  } catch {
    // A remote diagnostic may contain a signed URL or session details. Keep only the fixed event.
    warn()
    throw new Error('Could not read the command list')
  }
}

export function commandReading(reading: CommandReading, fetching: boolean) {
  if (fetching || reading.state === 'unknown') return { advertised: undefined, fallback: false }
  const advertised = reading.state === 'value' && !reading.error ? reading.value.advertised : undefined
  return { advertised, fallback: advertised === undefined }
}

export function mobileSlashItems(
  advertised: readonly SessionpageAdvertisedCommand[] | undefined,
  scanned: readonly CreationSkill[],
): CommandItem[] {
  if (!advertised) return scanned.map(skill => ({
    id: skill.id, name: skill.name, label: skill.name, description: skill.description, behavior: 'insert',
    // Old hosts gave us the real reference, not a command token. Keep that reference instead of guessing a token.
    fileReference: { id: skill.id, label: skill.id, name: skill.name, description: skill.description, kind: 'file' },
  }))
  return advertised.filter(command => !clientSlashCommand(command.token)).map(command => ({
    ...command, id: command.name, behavior: 'insert',
  }))
}

/** The desktop's own commands this phone has a control for: choosing or sending one opens it in the Work sheet. */
export function workSlashCommand(text: string): 'model' | 'effort' | undefined {
  const command = clientSlashCommand(text)
  return command === 'model' || command === 'effort' ? command : undefined
}

export function matchesAdvertisedCommand(text: string, advertised: readonly SessionpageAdvertisedCommand[] | undefined): boolean {
  const token = text.trimStart().split(/\s/, 1)[0]
  return !!advertised?.some(command => command.token === token)
}
