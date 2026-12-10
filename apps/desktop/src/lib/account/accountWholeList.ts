import { ACCOUNT_REVISION_CURSOR_KEY } from '../accountRevisionRuntime'
import type { AccountImRepository } from '../imRepository'
import { rendererLogger } from '../log'
import { prefetchMessages } from '../messageIngest'

const log = rendererLogger('im/whole-list')

/**
 * At open: the message store warms the windows of the stored list's conversations from disk. It reads nothing from the
 * server: what it may keep follows the chat projection's cells and the topic lists (@@@watcher-topics).
 */
export async function initializeAccountSync(repository: AccountImRepository): Promise<void> {
  await prefetchMessages(repository.accountId, repository.snapshot().chat.map(row => row.id))
}

/**
 * @@@whole-list — the account caught up by the whole list (no cursor yet, the journal far behind, or a gap): the chat
 * list's whole read (published by its owner; its cells tell the message store what it may keep), its windows warmed,
 * and the cursor moves to the revision that read is as of. There is no account snapshot: the list is the list read.
 */
export async function resnapshotFromWholeList(
  repository: AccountImRepository,
  readWhole: (signal: AbortSignal) => Promise<{ revision: string; chatIds: readonly string[] }>,
  signal: AbortSignal,
): Promise<void> {
  const startedAt = performance.now()
  const { revision, chatIds } = await readWhole(signal)
  await prefetchMessages(repository.accountId, [...chatIds])
  await repository.transaction(transaction => transaction.putSyncState(ACCOUNT_REVISION_CURSOR_KEY, { revision }))
  log.info({ revision, chats: chatIds.length, ms: Math.round(performance.now() - startedAt) }, 'account caught up by the whole list')
}
