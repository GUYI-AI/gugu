import { contactAliases } from '@/lib/contactsReplicas'
import { useReplica } from '@/lib/replica'

const NONE: Readonly<Record<string, string | null>> = {}

/** My aliases for people, by their id; none until read. Read once a run: the account log tells of each change after. */
export function useContactAliases(): Readonly<Record<string, string | null>> {
  const reading = useReplica(contactAliases, [])
  return reading.state === 'value' ? reading.value : NONE
}
