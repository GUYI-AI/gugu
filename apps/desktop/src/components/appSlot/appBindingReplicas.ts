import { events, rpc } from '@/session/renderer/lib/ipc'
import { replica } from '@/lib/replica'
import { appsInventoryChangedChannel } from '@/session/shared/extensions/marketEvents'
import type { StoredUnreadBinding } from '@/session/shared/extensions/unread-binding'

export const appUnreadBindings = replica({
  name: 'appUnreadBindings',
  scope: 'account',
  networkMode: 'always',
  read: async (owner: string): Promise<Record<string, StoredUnreadBinding>> => {
    const result = await rpc.extensions.conversationUnreadBindings({ ownerId: owner })
    if (!result.success || result.data.ownerId !== owner) throw new Error('Unread binding authority unavailable')
    return result.data.bindings
  },
  fresh: Infinity,
  watch: { start: () => events.on(appsInventoryChangedChannel, () => { void appUnreadBindings.refresh() }) },
})
