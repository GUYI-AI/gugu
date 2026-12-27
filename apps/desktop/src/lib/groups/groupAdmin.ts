import { createGroupAdmin } from '@gugu/core/cloud/groupAdmin'
import { chatDb, getCurrentAuthUserId } from '../supabase'

export async function currentGroupAdmin() {
  return createGroupAdmin(chatDb, await getCurrentAuthUserId())
}

/** The owner hands the group to a human member and becomes an admin (gugu-backend chat.transfer_group_owner_as). */
export async function transferGroupOwner(chatId: string, newOwnerUserId: string): Promise<void> {
  await (await currentGroupAdmin()).transferOwner(chatId, newOwnerUserId)
}
