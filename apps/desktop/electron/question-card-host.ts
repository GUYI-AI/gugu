import { createLogger } from './lib/logger'
import { allAskCards, endProcessBoundAskCards, markAskCardSynced, onAskCardsChanged, takeOverQuestionCards } from './session/main/core/asks/ask-cards'
import { unpublishedQuestionCards } from './session/main/core/sessions/agent-question-store'
import { createQuestionCardSync } from './sessionpage/question-card-sync'
import { makeChatClient, onElectronCloudAnswer } from './supabase'

type ReadQuestionCardAuth = Parameters<typeof createQuestionCardSync>[0]['auth']

export function startDesktopQuestionCardSync(auth: ReadQuestionCardAuth): ReturnType<typeof createQuestionCardSync> {
  let recovered = false
  const sync = createQuestionCardSync({
    auth,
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
    publish: async (auth, messageId, result) => {
      const { data, error } = await makeChatClient(auth.accessToken).rpc('settle_agent_question_card', {
        p_message_id: messageId,
        p_state: result.state,
        p_answers: 'answers' in result ? result.answers : null,
      })
      if (error) throw new Error(`Question card update failed: ${error.message}`)
      return data
    },
    failed: error => createLogger('question-card/sync').warn({ error: String(error) }, 'Question card result is waiting to synchronize'),
  })
  onAskCardsChanged(() => { void sync.wake() })
  onElectronCloudAnswer(sync.cloudAnswered)
  return sync
}
