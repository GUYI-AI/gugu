import { replica } from '@/lib/replica'
import { dataClient } from '@/lib/supabase'
import { readCustomerSupport, type CustomerSupport } from './customerSupport'

export const support = replica<[], CustomerSupport | null>({
  name: 'customerSupport',
  scope: 'account',
  networkRead: async ({ postgrest }) => {
    const { data, error } = await postgrest(dataClient.schema('support_dm').rpc('support_whoami'))
    if (error) throw new Error(error.message)
    return readCustomerSupport(data)
  },
  // Closing a question elsewhere need not add a message to this chat.
  refreshEvery: (state, error) => error || state?.questions.length ? 30_000 : false,
})

// The server verifies and answers a question in one transaction. Its reply arrives via normal chat sync.
export async function confirmSupportQuestion(questionId: string, solved: boolean) {
  const entry = support.at()
  const { data, error, status } = await dataClient.schema('support_dm').rpc('support_confirm', {
    p_question_id: questionId,
    p_solved: solved,
  })
  const expired = status === 409 && error?.message === 'support_confirmation_expired'
  if (error && !expired) throw new Error(error.message)
  if (!expired && (typeof data?.message_id !== 'string' || !data.message_id.trim())) {
    throw new Error('Missing support confirmation message ID')
  }
  entry.set(current => current && { ...current, questions: current.questions.filter(id => id !== questionId) })
  return expired ? 'expired' : 'confirmed'
}
