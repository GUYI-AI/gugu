import { useMemo } from 'react'
import { edition } from '@gugu/edition/renderer'
import { contactAliases } from '@/lib/contactsReplicas'
import { useReplica } from '@/lib/replica'
import { useAuth } from '@/store/auth'
import { useContact } from './useContact'

/** The directory supplies the people. My names for them come only from my account's alias list. */
export function useDirectoryWithAliases() {
  const directory = edition.directory.useMembers()
  const owner = useAuth().user?.id
  const ready = !!owner && directory.section?.count !== undefined
  const reading = useReplica(contactAliases, ready && directory.people.length ? [] : null)
  const aliases = reading.state === 'value' && !reading.error ? reading.value : undefined
  const people = useMemo(() => directory.people.map(person => ({
    ...person,
    // An unknown name must not become an editable empty field. Only a successful read can say there is none.
    alias: ready && aliases && person.id !== owner && person.type === 'human' && !person.removed_at
      ? aliases[person.id] ?? null : undefined,
  })), [aliases, directory.people, owner, ready])
  return { ...directory, people }
}

/** Only alias editors include colleagues. An organization membership never creates a friendship. */
export function useAliasTarget(id: string | null | undefined) {
  const contact = useContact(id)
  const directory = useDirectoryWithAliases()
  const target = contact ?? directory.people.find(person => person.id === id)
  return target?.alias === undefined ? undefined : target
}
