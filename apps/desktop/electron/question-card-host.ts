import { createLogger } from './lib/logger'
import { startQuestionCardSync } from './sessionpage/question-card-store'
import { makeChatClient, onElectronCloudAnswer } from './supabase'

type ReadQuestionCardAuth = Parameters<typeof startQuestionCardSync>[0]['auth']

export function startDesktopQuestionCardSync(auth: ReadQuestionCardAuth): ReturnType<typeof startQuestionCardSync> {
  const sync = startQuestionCardSync({
    auth,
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
  onElectronCloudAnswer(sync.cloudAnswered)
  return sync
}
