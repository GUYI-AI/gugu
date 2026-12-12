import { isRevisionGap, RESNAPSHOT_AFTER_ROWS, REVISION_PAGE_SIZE, validatePage, type AccountRevisionPage, type AccountRevisionSource } from '../accountRevisionRuntime'
import { ingestMessages, localMessageQueries } from '../messageIngest'
import { messageRevisionWrites } from '../messageRevisionWrites'
import { initializeMessageWindows, messageWindow } from '../messageWindows'

/** Align before publishing any cached window. First upgrade deliberately starts empty at S. */
export async function alignMessageStore(accountId: string, target: string,
  source: Pick<AccountRevisionSource, 'syncSince'>, signal: AbortSignal): Promise<void> {
  if (messageWindow(accountId, '') === null) return
  const initial = await localMessageQueries().throughRevision(accountId)
  const baseline = () => ingestMessages(accountId, { writes: [], revisions: [], throughRevision: target })
  if (initial === null) { await baseline(); return }
  // The store is a cache: when its rows are gone from the server, or replaying them costs more than reading again
  // (@@@bounded-catch-up — both ends are known, so the distance is exact), it starts over empty at the target.
  const startOver = async () => {
    await ingestMessages(accountId, 'clear')
    initializeMessageWindows(accountId)
    await baseline()
  }
  if (BigInt(target) - BigInt(initial) > BigInt(RESNAPSHOT_AFTER_ROWS)) { await startOver(); return }
  let cursor = initial
  while (BigInt(cursor) < BigInt(target)) {
    signal.throwIfAborted()
    const page: AccountRevisionPage | null = await source.syncSince(cursor, REVISION_PAGE_SIZE, signal).catch(async (error: unknown) => {
      if (!isRevisionGap(error)) throw error
      await startOver()
      return null
    })
    if (!page) return
    signal.throwIfAborted()
    validatePage(page, cursor)
    const operations = page.operations.filter(operation => BigInt(operation.revision) <= BigInt(target))
    if (!operations.length) throw new Error('Message replay ended before the snapshot revision')
    cursor = operations[operations.length - 1]!.revision
    await ingestMessages(accountId, messageRevisionWrites(accountId, operations, cursor))
  }
}
