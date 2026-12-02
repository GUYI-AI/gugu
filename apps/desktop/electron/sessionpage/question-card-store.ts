// The session's agent-question store, wired into the question card sync and into card posting here, so the main process
// passes only its own parts (the account, the publish call, its log) and holds no store functions.
import {
  allAgentQuestionRecords,
  markPublicQuestionCardSynced,
  onAgentQuestionRecordsChanged,
  rememberPublicQuestionCard,
} from '../session/main/core/sessions/agent-question-store'
import { withQuestionCard } from './question-card'
import { createQuestionCardSync } from './question-card-sync'

type QuestionCardSyncDeps = Parameters<typeof createQuestionCardSync>[0]

/** The sync over the store's records: a committed card is marked synced, and a change to the records wakes it. */
export function startQuestionCardSync(
  deps: Pick<QuestionCardSyncDeps, 'auth' | 'publish' | 'failed'>,
): ReturnType<typeof createQuestionCardSync> {
  const sync = createQuestionCardSync({
    ...deps,
    records: allAgentQuestionRecords,
    committed: record => markPublicQuestionCardSynced(record.sessionId, record.item.itemId),
  })
  onAgentQuestionRecordsChanged(() => { void sync.wake() })
  return sync
}

/** withQuestionCard for one session: the card it posts is remembered on that session's question record. */
export function withSessionQuestionCard(
  sessionId: string,
  input: Omit<Parameters<typeof withQuestionCard>[0], 'onPosting'>,
): Promise<unknown> {
  return withQuestionCard({
    ...input,
    onPosting: (questionId, card) => rememberPublicQuestionCard(sessionId, questionId, card),
  })
}
