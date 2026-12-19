import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { botApiRoot, createGroupBots, type GroupBot, type GroupBots } from '@gugu/core/cloud/groupBots'
import { formatRelativeTime } from '@/i18n/format'
import { chatDb, identityDb } from '../supabase'

export { GROUP_BOT_LIMIT, GROUP_BOT_NAME_MAX, GROUP_BOT_ORIGIN_MAX, type GroupBot, type MyBot } from '@gugu/core/cloud/groupBots'

// gugu-dev#2745 群机器人在 App 里:以已登录的人自己的身份调(gugu-supabase #739 的函数自己判权限)。
export function currentGroupBots(): GroupBots {
  return createGroupBots(chatDb, identityDb)
}

/** 「一小时以上没来取」从这里起算(设计稿:@ 选人的提示、列表那一行)。 */
const IDLE_MS = 60 * 60 * 1000

/** What the last poll says: switched off, never came (等第一次来取), not for over an hour, or came lately. */
export type GroupBotLink = 'disabled' | 'waiting' | 'idle' | 'linked'

export function groupBotLink(bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>, now: number): GroupBotLink {
  if (bot.disabled) return 'disabled'
  if (!bot.lastPolledAt) return 'waiting'
  return now - Date.parse(bot.lastPolledAt) > IDLE_MS ? 'idle' : 'linked'
}

/** A messaging-namespace translate (the card passes its own with `ns`). */
export type MessagingT = (key: string, options?: Record<string, unknown>) => string

/** 「3 分钟前来取过消息」/「2 小时没来取消息了」/「等第一次来取」/「已停用」, the line under a bot's name. */
export function groupBotPollLine(t: MessagingT, bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>, now: number): string {
  const link = groupBotLink(bot, now)
  if (link === 'disabled') return t('group.bots.disabledLine')
  if (link === 'waiting' || !bot.lastPolledAt) return t('group.bots.waitingLine')
  if (link === 'linked') return t('group.bots.polledAgo', { time: formatRelativeTime(bot.lastPolledAt, { mode: 'elapsed' }) })
  const hours = Math.floor((now - Date.parse(bot.lastPolledAt)) / IDLE_MS)
  return hours < 24 ? t('group.bots.idleHours', { count: hours }) : t('group.bots.idleDays', { count: Math.floor(hours / 24) })
}

/** The @ picker's line under a bot that may not answer soon: switched off, never connected, or not for over an hour. */
export function groupBotMentionHint(t: MessagingT, bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>, now: number): string | null {
  const link = groupBotLink(bot, now)
  return link === 'linked' ? null : link === 'waiting' ? t('group.bots.notLinked') : groupBotPollLine(t, bot, now)
}

/** The text the creator hands to whatever runs the bot. The key is in it only when it was just shown (create, regenerate). */
export function groupBotInstructions(t: MessagingT, name: string, token: string | null): string {
  const root = botApiRoot(getSupabaseUrl())
  return t('group.bots.instructions', { name, token: token ?? t('group.bots.tokenPlaceholder'), root, interpolation: { escapeValue: false } })
}

/** Bots this viewer may manage: its creator only (rename, picture, key, origin, switch, delete). */
export const isOwnBot = (bot: Pick<GroupBot, 'ownerUserId'>, viewer: string | null | undefined) => !!viewer && bot.ownerUserId === viewer
