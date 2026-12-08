import { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionRuntime'
import { imSelectors, type AccountImRepository } from '../imRepository'
import { currentAuthSessionSignal } from '../authSessionLoss'
import { rendererLogger } from '../log'
import { alignMessageStore } from '../messageStoreRecovery'
import { prefetchMessages } from '../messageIngest'
import { createSupabaseAccountRevisionSource } from '../supabaseAccountRevisionSource'

const log = rendererLogger('im/whole-list')

/**
 * At open: with a stored cursor the message store aligns itself to it and warms its windows. Without one nothing is read
 * here: the revision runtime's first drain reads the whole list (`resnapshotFromWholeList`) and sets the cursor.
 */
export async function initializeAccountSync(repository: AccountImRepository): Promise<void> {
  const cursor = imSelectors.syncState(ACCOUNT_REVISION_CURSOR_KEY)(repository.snapshot()) as { revision?: unknown } | undefined
  if (typeof cursor?.revision !== 'string' || !/^(0|[1-9]\d*)$/.test(cursor.revision)) return
  await alignMessageStore(repository.accountId, cursor.revision, createSupabaseAccountRevisionSource(), currentAuthSessionSignal())
  await prefetchMessages(repository.accountId, repository.snapshot().chat.map(row => row.id))
}

/**
 * @@@whole-list — the account caught up by the whole list (no cursor yet, the journal far behind, or a gap): the chat
 * list's whole read (published by its owner), then the message store aligns itself to the revision that read is as of,
 * and the cursor moves there. There is no account snapshot: the list is the list read, the messages are the store's.
 */
export async function resnapshotFromWholeList(
  repository: AccountImRepository,
  readWhole: (signal: AbortSignal) => Promise<{ revision: string; chatIds: readonly string[] }>,
  signal: AbortSignal,
): Promise<void> {
  const startedAt = performance.now()
  const { revision, chatIds } = await readWhole(signal)
  await alignMessageStore(repository.accountId, revision, createSupabaseAccountRevisionSource(), signal)
  await prefetchMessages(repository.accountId, [...chatIds])
  await repository.transaction(transaction => transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision }))
  log.info({ revision, chats: chatIds.length, ms: Math.round(performance.now() - startedAt) }, 'account caught up by the whole list')
}
