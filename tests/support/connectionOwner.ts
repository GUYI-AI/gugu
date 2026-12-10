import * as owner from '../../apps/desktop/src/lib/connection/connectionOwner'

const joined = new Set<string>()

/** As the channel registry says a join, remembered until the next reset. */
export function noteJoining(topic: string): void {
  joined.add(topic)
  owner.noteJoining(topic)
}

/** The connection as a process starts with it, said by its own signals: no channel held, the OS online, the socket up. */
export function resetConnectionOwner(): void {
  joined.forEach(owner.forgetChannel)
  joined.clear()
  owner.noteOs(true, { initial: true })
  owner.noteSocket('open')
}
