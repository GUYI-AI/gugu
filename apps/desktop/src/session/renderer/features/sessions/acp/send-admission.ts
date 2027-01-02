import { canQueueNativeInput } from './queue-native-input'
import type { AcpChatStore } from './acp-chat-store'

/** What a task says about sending now: asked by the composer's Send and by a page's button alike (`composerCanSubmit`). */
export function sendAdmission(store: AcpChatStore) {
  const { canSubmit, isWorking } = store.affordances
  return { promptReady: canSubmit, isWorking, reverting: store.reverting, editingMessage: !!store.messageEdit, queuesOffline: canQueueNativeInput(store) }
}
