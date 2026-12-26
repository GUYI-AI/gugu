import { isTransientNetworkError } from '@gugu/core/shared/networkError'
import { isConnectionLostError } from '@renderer/features/sessions/acp/acp-load-error'
import { toast } from '@renderer/lib/hooks/use-toast'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { messageForUser } from '@/lib/userFacingError'

/** Given back while its computer's answer was lost: the message may still wait there, and cancelling it again adds no second copy. */
const givenBack = new Set<string>()
const cancelling = new Set<string>()

/**
 * Take a message that waits for the person's choice back into the composer. Its computer decides: it lets go only of a
 * message it has not handed to the agent. When its answer is lost the words come back all the same, and the person is told.
 */
export async function cancelWaitingInput({ id, text, discard, giveBack }: {
  id: string; text: string; discard: () => Promise<unknown>; giveBack: (text: string) => void
}): Promise<void> {
  if (cancelling.has(id)) return
  cancelling.add(id)
  try {
    await discard()
    if (!givenBack.delete(id)) giveBack(text)
  } catch (error) {
    if (!isConnectionLostError(error) && !isTransientNetworkError(error)) {
      toast({ title: translateSessionMessage('transcript.cancelSendFailed'), description: messageForUser(error), variant: 'destructive' })
      return
    }
    if (!givenBack.has(id)) giveBack(text)
    givenBack.add(id)
    toast({ title: translateSessionMessage('transcript.cancelSendUnconfirmed') })
  } finally { cancelling.delete(id) }
}
