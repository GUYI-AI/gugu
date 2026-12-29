/**
 * @@@blocked-senders - whose messages never show here: the people I blocked and their agents, from chat.my_blocks
 * (./safety writes it). The server leaves them out of every read; the channels a whole room shares carry every member's
 * messages to every member, so their readers ask this.
 */
let blocked: ReadonlySet<string> = new Set()

export const setBlockedSenders = (ids: readonly string[]): void => { blocked = new Set(ids) }
export const isBlockedSender = (id: unknown): boolean => typeof id === 'string' && blocked.has(id)
export const hasBlockedSenders = (): boolean => blocked.size > 0
