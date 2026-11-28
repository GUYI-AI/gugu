import { advanceMemberReadSeq } from '@gugu/core/shared/ui/messageState'
import { readDeliveryRevision, readMemberReadRevision, readMemberRosterRevision, readMessageCreatedRevision, readRevisionResourceKey, type AccountRevisionEvent, type AccountRevisionListener } from '../lib/accountRevisionCoordinator'

type SubscribeAccountRevision = (event: AccountRevisionEvent, listener: AccountRevisionListener) => () => void
type Verified = { overlaysAt?: number; readsAt?: number; reads?: Record<string, number> }

/**
 * @@@window-verified — what a closed conversation's held window still knows. An open line applies its reactions,
 * receipts and read positions as they arrive (subscribeChatLineRevisions); a closed one gets only its rows (account
 * ingest), so its overlays and others' read positions go stale exactly when one of those revisions names it. Each such
 * revision bumps the chat's generation; an open's check records the generation it began at. A reopen whose marks equal
 * the current generation skips the check (the window check, active_members) and draws what it holds.
 * A read position that arrives with its value while closed is applied to the held positions instead of bumping.
 * In memory only: a restart checks once per chat.
 *
 * Two changes to "not delivered" marks (message_agent_delivery_blocks) come with no revision naming the chat:
 * - an agent's session archived or restored (or the agent removed) back-fills marks on messages in its offline interval
 *   and publishes only presence_changed. A change of its lifecycle (account status, session lifecycle revision) bumps
 *   every chat's overlays, open or closed: archival is rare and the agent's chats are not known here.
 * - a message this account sent from another device arrives as message_created without its marks (the sending device
 *   got them in its send answer). One of mine in a closed chat bumps that chat.
 */
export class WindowVerification {
  private readonly overlaysGen = new Map<string, number>()
  private readonly readsGen = new Map<string, number>()
  private readonly verified = new Map<string, Verified>()
  /** Bumped for every chat at once (an agent's lifecycle changed); added to each chat's own overlays generation. */
  private overlaysAll = 0
  private readonly lifecycles = new Map<string, string>()

  constructor(private readonly isObserved: (chatId: string) => boolean) {}

  begin(chatId: string) {
    const overlaysAt = (this.overlaysGen.get(chatId) ?? 0) + this.overlaysAll, readsAt = this.readsGen.get(chatId) ?? 0
    const held = this.verified.get(chatId)
    return {
      overlaysClean: held?.overlaysAt === overlaysAt,
      reads: held?.readsAt === readsAt ? held.reads : undefined,
      overlaysChecked: () => { this.verified.set(chatId, { ...this.verified.get(chatId), overlaysAt }) },
      readsChecked: (reads: Record<string, number>) => { this.verified.set(chatId, { ...this.verified.get(chatId), readsAt, reads }) },
    }
  }
  /** The line closes: keep the positions it kept current, under the mark its check earned. */
  closed(chatId: string, reads: Record<string, number>): void {
    const held = this.verified.get(chatId)
    if (held?.reads) held.reads = reads
  }
  forget(chatId: string): void { this.verified.delete(chatId) }

  private bump(gens: Map<string, number>, chatId: string): void {
    if (!this.isObserved(chatId)) gens.set(chatId, (gens.get(chatId) ?? 0) + 1)
  }

  watch(userId: string, subscribe: SubscribeAccountRevision): () => void {
    const stops = [
      subscribe('reaction_changed', (operations) => {
        for (const operation of operations) this.bump(this.overlaysGen, readRevisionResourceKey(operation.payload, 'reaction_changed').chatId)
      }),
      subscribe('delivery_changed', (operations) => {
        for (const operation of operations) this.bump(this.overlaysGen, readDeliveryRevision(operation.payload).chatId)
      }),
      subscribe('message_created', (operations) => {
        for (const operation of operations) {
          const created = readMessageCreatedRevision(operation.payload)
          if (!created.message || created.message.sender_user_id === userId) this.bump(this.overlaysGen, created.chatId)
        }
      }),
      subscribe('presence_changed', (operations) => {
        for (const operation of operations) {
          const raw = operation.payload as { agent_user_id?: unknown; presence?: { account_status?: unknown; session_lifecycle_revision?: unknown } | null } | null
          const id = typeof raw?.agent_user_id === 'string' ? raw.agent_user_id : null
          // No carried presence (an identity lifecycle notification): its lifecycle may have changed.
          const lifecycle = raw?.presence ? `${String(raw.presence.account_status)}:${String(raw.presence.session_lifecycle_revision)}` : null
          if (id && lifecycle !== null && this.lifecycles.get(id) === lifecycle) continue
          if (id && lifecycle !== null) this.lifecycles.set(id, lifecycle)
          this.overlaysAll += 1
        }
      }),
      subscribe('member_read_changed', (operations) => {
        for (const operation of operations) {
          const read = readMemberReadRevision(operation.payload)
          if (read.userId === userId || this.isObserved(read.chatId)) continue
          const held = this.verified.get(read.chatId)
          if (read.lastReadSeq !== null && held?.reads && read.userId in held.reads) held.reads = advanceMemberReadSeq(held.reads, read.userId, read.lastReadSeq)
          else this.bump(this.readsGen, read.chatId)
        }
      }),
      // Who is in the denominator, read as applyMemberRosterRevisions reads it on an open line: every write to a member
      // row sends this (each read position too), so only a leave (dropped) or someone not held (joined) counts.
      subscribe('chat_members_changed', (operations) => {
        for (const operation of operations) {
          const member = readMemberRosterRevision(operation.payload)
          if (member.memberId === userId || this.isObserved(member.chatId)) continue
          const held = this.verified.get(member.chatId)
          if (!member.memberId || !held?.reads) this.bump(this.readsGen, member.chatId)
          else if (member.left) held.reads = Object.fromEntries(Object.entries(held.reads).filter(([id]) => id !== member.memberId))
          else if (!(member.memberId in held.reads)) this.bump(this.readsGen, member.chatId)
        }
      }),
    ]
    return () => { for (const stop of stops) stop() }
  }
}
