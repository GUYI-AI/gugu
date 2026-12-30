import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { permanentlyRemove } from '@gugu/core/cloud/agentIdentityRemoval'
import type { ListenMode } from '@gugu/core/shared/types/chat'
import { chatService } from '../../lib/chat'
import { contactsService } from '../../lib/contacts'
import { validateAgentAvatarFile } from '../../lib/agentAvatar'
import { createGroupBots, type MyBot } from '@gugu/core/cloud/groupBots'
import { createThenDescribe, type GroupBot } from '../../lib/groups/groupBots'
import { confirmNewBot } from '../../lib/groups/inviteConfirm'
import { chatDb, identityDb } from '../../lib/supabase'
import { useChatStoreSelect } from '../../store/chatContext'
import { refreshFailure, replica, useReplica, valueOf } from '../../lib/replica'
import { messageForUser } from '../../lib/userFacingError'
import { subscribeRosterChanges } from '../../lib/rosterChanges'

/** gugu-dev#2745 As the signed-in person (gugu-supabase #739's functions decide who may do what). */
const currentGroupBots = () => createGroupBots(chatDb, identityDb)

/**
 * gugu-dev#2745 A group's bots, as every member of it reads them (chat.group_bots). The bot pages, the 「机器人」 badge
 * on a name, the profile card, the @ picker and a message's steps read this one entry. Every sender's name drawn asks for
 * it, so it is read once and then when its group's seats move (`subscribeRosterChanges` below); what moves without them
 * (its last poll) is read by who says it (`useReadAsShown`).
 */
export const groupBotList = replica({
  name: 'groupBots',
  scope: 'account',
  fresh: Infinity,
  read: async (_owner: string, chatId: string) => currentGroupBots().list(chatId),
})

/** The bots the viewer created, any group (contacts' 外部接入 group). */
export const myBotList = replica({
  name: 'myBots',
  scope: 'account',
  read: async (_owner: string) => currentGroupBots().mine(),
})

// A bot added, removed or approved anywhere (by anyone, or on the server) moves its group's seats: the held lists of that
// group, and the viewer's own (seated), are read again. ❌ only after this viewer's own change.
subscribeRosterChanges((_viewer, changes) => {
  const rooms = new Set(changes.map((change) => change.chatId))
  for (const chatId of rooms) if (groupBotList.entries(chatId).length) void groupBotList.refresh(chatId)
  if (myBotList.entries().length && [...rooms].some((chatId) => valueOf(myBotList.entries()[0]?.reading)?.some((bot) => bot.homeChatId === chatId))) void myBotList.refresh()
})

/** A bot sits in its group and that group's topics: a topic's bots are its group's list. A DM has none, and is not asked. */
function useBotHome(chatId: string | null | undefined): string | null {
  return useChatStoreSelect((store) => {
    if (!chatId) return null
    const chat = store.chats.find((entry) => entry.id === chatId)
    if (!chat || chat.kind === 'dm') return null
    return chat.kind === 'topic' && chat.source_chat_id ? chat.source_chat_id : chat.id
  })
}

/** A surface that says when a bot last polled, or its settings, reads the list as it opens; those opening together, once. */
function useReadAsShown(home: string | null) {
  useEffect(() => { if (home && !groupBotList.isFetching(home)) void groupBotList.refresh(home) }, [home])
}

/**
 * One of the viewer's own bots, or null (not one, or not read yet). `read: false`: a row of a list, which shows what the
 * list's own page read (`useContactsSections`); every row reading it again is a request per row scrolled in.
 */
export function useMyBot(userId: string, options?: { read: false }): MyBot | null {
  return valueOf(useReplica(myBotList, [], options))?.find((bot) => bot.id === userId) ?? null
}

/** This group's bots by id; empty until read (a name shows no badge rather than a guessed one). */
export function useGroupBotMap(chatId: string | null): ReadonlyMap<string, GroupBot> {
  const home = useBotHome(chatId)
  const bots = valueOf(useReplica(groupBotList, home ? [home] : null))
  return new Map((bots ?? []).map((bot) => [bot.id, bot]))
}

/** 「机器人 3 个」(gugu-dev#2745):本群在座的机器人数,读到之前不写数。 */
export function useGroupBotCount(chatId: string): string | undefined {
  const { t } = useTranslation('messaging')
  const home = useBotHome(chatId)
  const bots = valueOf(useReplica(groupBotList, home ? [home] : null))
  return bots ? t('group.bots.count', { count: bots.filter((bot) => bot.seated).length }) : undefined
}

/** The bot behind this member of this group, or null (not a bot, or the list is not read yet). */
export function useGroupBot(chatId: string | null | undefined, userId: string | null | undefined): GroupBot | null {
  const home = useBotHome(chatId)
  const bots = valueOf(useReplica(groupBotList, home && userId ? [home] : null))
  return bots?.find((bot) => bot.id === userId) ?? null
}

/** The same, where the bot's last poll or switch is said (its card, the @ picker). */
export function useShownGroupBot(chatId: string | null | undefined, userId: string | null | undefined): GroupBot | null {
  const bot = useGroupBot(chatId, userId)
  const home = useBotHome(chatId)
  useReadAsShown(bot ? home : null)
  return bot
}

/** Every bot held now: each group list read, then the viewer's own. */
const heldBots = (): (GroupBot | MyBot)[] => [
  ...groupBotList.entries().flatMap((entry) => valueOf(entry.reading) ?? []),
  ...myBotList.entries().flatMap((entry) => valueOf(entry.reading) ?? []),
]

let knownBots: { key: string; ids: ReadonlySet<string> } = { key: '', ids: new Set() }
/** Every bot any held list names (a group's, or the viewer's own), as one set that changes only when its members do. */
function readKnownBots(): ReadonlySet<string> {
  const ids = heldBots().map((bot) => bot.id)
  const key = [...new Set(ids)].sort().join(',')
  if (key !== knownBots.key) knownBots = { key, ids: new Set(ids) }
  return knownBots.ids
}
const subscribeKnownBots = (listener: () => void) => {
  const offs = [groupBotList.subscribe([], listener), myBotList.subscribe([], listener)]
  return () => { for (const off of offs) off() }
}

/**
 * Whether this agent is a bot, as far as any group's list was read (outside render: permission checks). A bot is one in
 * every chat it sits in (its group, that group's topics), so any list that has it says so.
 */
export const isGroupBot = (userId: string) => readKnownBots().has(userId)

/** The same, for drawing: a bot runs elsewhere, so it has no presence to show (no dot, no 「离线」). */
export function useKnownBots(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeKnownBots, readKnownBots, readKnownBots)
}

/** 删除机器人(gugu-dev#2745): its creator's explicit removal of an owned agent; the identity goes, and its key stops working with it. */
async function deleteGroupBot(botId: string) {
  await permanentlyRemove({ agentId: botId, client: identityDb })
}

export type GroupBotsState = ReturnType<typeof useGroupBots>

/** Every change reads the list again (what the database keeps is the answer); a failed change says why and keeps the list. */
export function useGroupBots(chatId: string) {
  const reading = useReplica(groupBotList, [chatId])
  useReadAsShown(chatId)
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
    create: async (input: { name: string; origin: string; bio: string; avatar: File | null }) => {
      // A picture that would be refused is refused before the bot exists.
      const refused = input.avatar ? validateAgentAvatarFile(input.avatar) : null
      if (refused) { setChangeError(refused); return null }
      const { avatar } = input
      setChangeError(null)
      const go = await confirmNewBot(chatId).catch((failure: unknown) => { setChangeError(messageForUser(failure)); return null })
      if (!go) return null
      const made = await change(() => createThenDescribe(
        () => currentGroupBots().create(chatId, input.name.trim(), input.origin.trim() || null, go.confirmed),
        [
          ...(input.bio.trim() ? [(botId: string) => contactsService.updateOwnedAgentProfile(botId, { bio: input.bio })] : []),
          ...(avatar ? [(botId: string) => contactsService.uploadOwnedAgentAvatar(botId, avatar)] : []),
        ]))
      // The bot is made and its key goes to the connect page; a failed bio or picture is said there.
      if (made?.describeError) setChangeError(messageForUser(made.describeError))
      return made?.bot ?? null
    },
    rotate: (bot: GroupBot) => change(() => currentGroupBots().rotate(bot.id)),
    setOrigin: (bot: GroupBot, origin: string) => change(() => currentGroupBots().setOrigin(bot.id, origin.trim() || null)),
    setDisabled: (bot: GroupBot, disabled: boolean) => change(() => currentGroupBots().setDisabled(bot.id, disabled)),
    setProfile: (bot: GroupBot, fields: { display_name?: string; bio?: string }) => change(() => contactsService.updateOwnedAgentProfile(bot.id, fields)),
    setAvatar: (bot: GroupBot, file: File) => change(() => contactsService.uploadOwnedAgentAvatar(bot.id, file)),
    /** What it receives: the group managers' to change (the database refuses its creator otherwise). */
    setListenMode: (bot: GroupBot, mode: ListenMode) => change(() => chatService.setAgentListenMode(chatId, bot.id, mode)),
    remove: (bot: GroupBot) => change(() => deleteGroupBot(bot.id)),
  }
}
