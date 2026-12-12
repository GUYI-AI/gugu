import { mentionsFor } from '../messages/mentionWindow'
import { z } from 'zod'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { assemble, entityKey, membershipId, missingDependencies, type Cell, type EntityValue, type ProjectionCache } from '../chatProjectionAlgebra'
import { lineValue, membershipValue } from '../chatProjection'
import { displayIdentityFromRow } from '../displayIdentity'
import { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionRuntime'
import { imSelectors, writeChatRows, type AccountImRepository } from '../imRepository'
import { chatDb } from '../supabase'
import { currentAuthSessionSignal } from '../authSessionLoss'
import { composerCardLine } from '../composerCardCopy'
import { rendererLogger } from '../log'
import { alignMessageStore } from '../messageStoreRecovery'
import { ingestMessages, prefetchMessages } from '../messageIngest'
import { messageAccessWrites } from '../messageRevisionWrites'
import { createSupabaseAccountRevisionSource } from '../supabaseAccountRevisionSource'
import { noteBackendAnswer } from '@gugu/core/cloud/backendReachability'

const log = rendererLogger('im/snapshot')
const row = z.record(z.string(), z.unknown())
const schema = z.object({
  account_id: z.string().min(1), revision: z.string().regex(/^(0|[1-9]\d*)$/),
  chats: z.array(row), memberships: z.array(row), identities: z.array(row),
  previews: z.array(row), attention: z.array(row), overrides: z.array(row),
  presence: z.record(z.string(), z.object({ presence: row })),
})

/** Decode into the existing projection algebra; there is no second list assembler. */
export function decodeAccountSnapshot(value: unknown, accountId: string) {
  const snapshot = schema.parse(value)
  if (snapshot.account_id !== accountId) throw new Error('account snapshot crossed account boundary')
  const cells = new Map<string, Cell>()
  const put = (family: Parameters<typeof entityKey>[0], id: unknown, value: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error(`account snapshot ${family} requires id`)
    const key = entityKey(family, id)
    if (cells.has(key)) throw new Error(`account snapshot duplicated ${key}`)
    cells.set(key, { stamp: snapshot.revision, value: value as EntityValue | null })
  }
  for (const chat of snapshot.chats) put('chat', chat.id, { ...chat, last_message_at: null, last_message_preview: null })
  for (const member of snapshot.memberships) {
    if (typeof member.chat_id !== 'string' || typeof member.user_id !== 'string') throw new Error('invalid snapshot membership')
    put('membership', membershipId(member.chat_id, member.user_id), membershipValue(member))
  }
  for (const identity of snapshot.identities) put('identity', identity.id, displayIdentityFromRow(identity))
  // @@@list-line — a conversation's line is its attention row (with latest_seq / head_seq) and its preview row.
  // A preview row without a time is a conversation with no visible message: it has no preview (as list_rows says it).
  const previews = new Map(snapshot.previews.filter((preview) => preview.created_at != null).map((preview) => [String(preview.chat_id), {
    chat_id: String(preview.chat_id), created_at: String(preview.created_at),
    preview: typeof preview.preview === 'string' ? composerCardLine(preview.preview) : null,
    send_group_size: typeof preview.send_group_size === 'number' ? preview.send_group_size : null,
    ...(preview.is_sticker === true ? { is_sticker: true } : {}),
    notice: parseSystemNotice(preview as Parameters<typeof parseSystemNotice>[0]),
  }]))
  const lines = new Map(snapshot.attention.map((attention) => [String(attention.chat_id), lineValue(attention, previews.get(String(attention.chat_id)) ?? null)]))
  for (const chat of snapshot.chats) put('line', chat.id, lines.get(String(chat.id)) ?? null)
  const overrides = new Map(snapshot.overrides.map((value) => [value.target_kind === 'group' ? `group/${value.target_id}` : value.contact_user_id, value]))
  for (const identity of snapshot.identities) put('override', identity.id, overrides.get(identity.id) ?? null)
  for (const chat of snapshot.chats) {
    if (chat.kind === 'group') put('override', `group/${chat.id}`, overrides.get(`group/${chat.id}`) ?? null)
  }
  if (missingDependencies(cells, accountId).length > 0) throw new Error('account snapshot has incomplete identity or conversation closure')
  for (const row of snapshot.attention) mentionsFor(accountId, String(row.chat_id))?.check(row.mentions)
  return { revision: snapshot.revision, cells: cells as ProjectionCache, presence: snapshot.presence }
}

export async function initializeAccountSync(repository: AccountImRepository): Promise<void> {
  const cursor = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot()) as { revision?: unknown } | undefined
  if (typeof cursor?.revision === 'string' && /^(0|[1-9]\d*)$/.test(cursor.revision)) {
    await alignMessageStore(repository.accountId, cursor.revision, createSupabaseAccountRevisionSource(), currentAuthSessionSignal())
    await prefetchMessages(repository.accountId, repository.snapshot().chat.map(row => row.id))
    return
  }
  await commitAccountSnapshot(repository, currentAuthSessionSignal())
}

/**
 * The whole account at once: rebuild the local account from `sync_snapshot` and move the revision cursor to its revision.
 * The cold start's read (no cursor yet), and the revision runtime's when its cursor is too far behind or gone from the
 * server (@@@bounded-catch-up): one path for both.
 */
export async function commitAccountSnapshot(repository: AccountImRepository, signal: AbortSignal): Promise<void> {
  const startedAt = performance.now()
  // This pull is also the reading of backendReachability (before the account has a cursor it is the beat's pull).
  // TRANSITIONAL — p_attention asks for `attention` instead of the old unread counts; the server keeps the old answer as
  // the default for clients before the forced upgrade. Removed when the server flips that default (end of the delivery
  // migration): then this call takes no argument.
  const { data, error } = await chatDb.rpc('sync_snapshot', { p_attention: true }).abortSignal(signal)
    .then(answer => answer, (thrown: unknown) => ({ data: null, error: thrown }))
  if (!signal.aborted) noteBackendAnswer(!error)
  if (error) throw error
  const snapshot = decodeAccountSnapshot(data, repository.accountId)
  const chats = assemble(snapshot.cells, repository.accountId)
  await alignMessageStore(repository.accountId, snapshot.revision, createSupabaseAccountRevisionSource(), signal)
  await ingestMessages(repository.accountId, { writes: messageAccessWrites(snapshot.cells, repository.accountId, snapshot.cells.keys()), revisions: [] })
  await prefetchMessages(repository.accountId, chats.map(chat => chat.id))
  await repository.transaction((transaction) => {
    transaction.clear()
    writeChatRows(repository, transaction, chats)
    for (const [key, cell] of snapshot.cells) {
      if (key.startsWith('identity:') && cell.value) transaction.putIdentity(cell.value)
      if (key.startsWith('membership:') && cell.value) {
        const member = cell.value as unknown as { chat_id: string; user_id: string } & Record<string, unknown>
        transaction.putMembership(member.chat_id, member.user_id, member)
      }
    }
    for (const [id, payload] of Object.entries(snapshot.presence)) transaction.putPresence(id, payload.presence)
    transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision: snapshot.revision })
  })
  log.info({ revision: snapshot.revision, bytes: new TextEncoder().encode(JSON.stringify(data)).byteLength,
    ms: Math.round(performance.now() - startedAt), chats: chats.length }, 'account snapshot committed')
}
