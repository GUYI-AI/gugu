// The host's ask cards (@@@ask-cards), wired into the question card sync here, so the main process passes only its own
// parts (the account, the publish call, its log) and holds no store functions.
import {
  allAskCards,
  endProcessBoundAskCards,
  markAskCardSynced,
  onAskCardsChanged,
  takeOverQuestionCards,
} from '../session/main/core/asks/ask-cards'
import { unpublishedQuestionCards } from '../session/main/core/sessions/agent-question-store'
import { createQuestionCardSync } from './question-card-sync'

type QuestionCardSyncDeps = Parameters<typeof createQuestionCardSync>[0]

/** The sync over the host's cards: a committed card is marked synced, and a change to the cards wakes it. */
export function startQuestionCardSync(
  deps: Pick<QuestionCardSyncDeps, 'auth' | 'publish' | 'failed'>,
): ReturnType<typeof createQuestionCardSync> {
  let recovered = false
  const sync = createQuestionCardSync({
    ...deps,
    records: () => {
      // Once, at the first pass: what an earlier process left behind.
      if (!recovered) {
        takeOverQuestionCards(unpublishedQuestionCards())
        endProcessBoundAskCards()
        recovered = true
      }
      return allAskCards()
    },
    committed: record => markAskCardSynced(record.sessionId, record.itemId),
  })
  onAskCardsChanged(() => { void sync.wake() })
  return sync
}
