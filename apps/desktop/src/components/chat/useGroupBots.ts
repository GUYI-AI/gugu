import { useCallback, useState } from 'react'
import { permanentlyRemove } from '@gugu/core/cloud/agentIdentityRemoval'
import type { ListenMode } from '@gugu/core/shared/types/chat'
import { chatService } from '../../lib/chat'
import { contactsService } from '../../lib/contacts'
import { currentGroupBots, type GroupBot } from '../../lib/groups/groupBots'
import { identityDb } from '../../lib/supabase'
import { refreshFailure, replica, useReplica, valueOf } from '../../lib/replica'
import { messageForUser } from '../../lib/userFacingError'

/**
 * gugu-dev#2745 A group's bots, as every member of it reads them (chat.group_bots). The bot pages, the 「机器人」 badge
 * on a name, the profile card, the @ picker and a message's steps read this one entry.
 */
export const groupBotList = replica({
  name: 'groupBots',
  scope: 'account',
  read: async (_owner: string, chatId: string) => currentGroupBots().list(chatId),
})

/** The bots the viewer created, any group (contacts' 外部接入 group). */
export const myBotList = replica({
  name: 'myBots',
  scope: 'account',
  read: async (_owner: string) => currentGroupBots().mine(),
})

/** This group's bots by id; empty until read (a name shows no badge rather than a guessed one). */
export function useGroupBotMap(chatId: string | null): ReadonlyMap<string, GroupBot> {
  const bots = valueOf(useReplica(groupBotList, chatId ? [chatId] : null))
  return new Map((bots ?? []).map((bot) => [bot.id, bot]))
}

export type GroupBotsState = ReturnType<typeof useGroupBots>

/** Every change reads the list again (what the database keeps is the answer); a failed change says why and keeps the list. */
export function useGroupBots(chatId: string) {
  const reading = useReplica(groupBotList, [chatId])
  const [changeError, setChangeError] = useState<string | null>(null)
  const readError = refreshFailure(reading)

  const change = useCallback(async <T,>(run: () => Promise<T>): Promise<T | null> => {
    setChangeError(null)
    try {
      const result = await run()
      await Promise.all([groupBotList.refresh(chatId), myBotList.refresh()])
      return result
    } catch (failure) {
      setChangeError(messageForUser(failure))
      return null
    }
  }, [chatId])

  return {
    bots: valueOf(reading) ?? null,
    error: changeError ?? (readError ? messageForUser(readError) : null),
    clearError: () => setChangeError(null),
    /** The key comes back here once; the caller shows it on the connect page and nowhere else. */
    create: (input: { name: string; origin: string; bio: string; avatar: File | null }) => change(async () => {
      const bot = await currentGroupBots().create(chatId, input.name.trim(), input.origin.trim() || null)
      if (input.bio.trim()) await contactsService.updateOwnedAgentProfile(bot.id, { bio: input.bio })
      if (input.avatar) await contactsService.uploadOwnedAgentAvatar(bot.id, input.avatar)
      return bot
    }),
    rotate: (bot: GroupBot) => change(() => currentGroupBots().rotate(bot.id)),
    setOrigin: (bot: GroupBot, origin: string) => change(() => currentGroupBots().setOrigin(bot.id, origin.trim() || null)),
    setDisabled: (bot: GroupBot, disabled: boolean) => change(() => currentGroupBots().setDisabled(bot.id, disabled)),
    setProfile: (bot: GroupBot, fields: { display_name?: string; bio?: string }) => change(() => contactsService.updateOwnedAgentProfile(bot.id, fields)),
    setAvatar: (bot: GroupBot, file: File) => change(() => contactsService.uploadOwnedAgentAvatar(bot.id, file)),
    /** What it receives: the group managers' to change (the database refuses its creator otherwise). */
    setListenMode: (bot: GroupBot, mode: ListenMode) => change(() => chatService.setAgentListenMode(chatId, bot.id, mode)),
    /** Deleting is the creator's removal of an owned agent: the identity goes, and its key stops working with it. */
    remove: (bot: GroupBot) => change(() => permanentlyRemove({ agentId: bot.id, client: identityDb })),
  }
}
