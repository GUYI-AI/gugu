import type { AccountImRepository } from '../imRepository'
import { prefetchMessages } from '../messageIngest'

/**
 * At open: the message store warms the windows of the stored list's conversations from disk. It reads nothing from the
 * server: what it may keep follows the chat projection's cells and the topic lists (@@@watcher-topics).
 */
export async function initializeAccountSync(repository: AccountImRepository): Promise<void> {
  await prefetchMessages(repository.accountId, repository.snapshot().chat.map(row => row.id))
}
