import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { botApiRoot, type GroupBot } from '@gugu/core/cloud/groupBots'
import { formatRelativeTime } from '@/i18n/format'

export { GROUP_BOT_NAME_MAX, type GroupBot, type MyBot } from '@gugu/core/cloud/groupBots'

// gugu-dev#2745 机器人在 App 里怎么说:接通状态、最近连接那一行、接入说明。读写在 components/chat/useGroupBots。

/** 「一小时以上没连接」从这里起算(设计稿:@ 选人的提示、列表那一行)。 */
const IDLE_MS = 60 * 60 * 1000

/** What the last poll says: switched off, never came (还没连上), not for over an hour, or came lately. */
export type GroupBotLink = 'disabled' | 'waiting' | 'idle' | 'linked'

export function groupBotLink(bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>, now: number): GroupBotLink {
  if (bot.disabled) return 'disabled'
  if (!bot.lastPolledAt) return 'waiting'
  return now - Date.parse(bot.lastPolledAt) > IDLE_MS ? 'idle' : 'linked'
}

/** A messaging-namespace translate (the card passes its own with `ns`). */
export type MessagingT = (key: string, options?: Record<string, unknown>) => string

/** 「3 分钟前连接过」/「2 小时没连接了」/「还没连上」/「已停用」, the line under a bot's name. */
export function groupBotPollLine(t: MessagingT, bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>, now: number): string {
  const link = groupBotLink(bot, now)
  if (link === 'disabled') return t('group.bots.disabledLine')
  if (link === 'waiting' || !bot.lastPolledAt) return t('group.bots.waitingLine')
  if (link === 'linked') return t('group.bots.polledAgo', { time: formatRelativeTime(bot.lastPolledAt, { mode: 'elapsed' }) })
  const hours = Math.floor((now - Date.parse(bot.lastPolledAt)) / IDLE_MS)
  return hours < 24 ? t('group.bots.idleHours', { count: hours }) : t('group.bots.idleDays', { count: Math.floor(hours / 24) })
}

/** The line under a bot's name on its cards: said only while it cannot be reached at all. Once it has connected, nothing. */
export function groupBotStatusLine(t: MessagingT, bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>): string {
  return bot.disabled ? t('group.bots.disabledLine') : bot.lastPolledAt ? '' : t('group.bots.waitingLine')
}

/** The @ picker's line under a bot that may not answer soon: switched off, never connected, or not for over an hour. */
export function groupBotMentionHint(t: MessagingT, bot: Pick<GroupBot, 'disabled' | 'lastPolledAt'>, now: number): string | null {
  const link = groupBotLink(bot, now)
  return link === 'linked' ? null : link === 'waiting' ? t('group.bots.notLinked') : groupBotPollLine(t, bot, now)
}

/** What the market's bot products are stored as: a bot's `origin`, filled in when it is made from one. */
export const BOT_PRODUCT_ORIGINS = { dot: 'ChatGPT dot', muse: 'Muse' } as const

/**
 * The text the creator hands to whatever runs the bot: one frame, with the part about getting the key in and staying
 * online written for the product the bot came from, or for any platform. The key is in it only when it was just shown
 * (create, regenerate).
 */
export function groupBotInstructions(t: MessagingT, bot: Pick<GroupBot, 'name' | 'origin'>, token: string | null): string {
  const product = bot.origin === BOT_PRODUCT_ORIGINS.muse ? 'muse' : bot.origin === BOT_PRODUCT_ORIGINS.dot ? 'dot' : 'general'
  const values = { name: bot.name, token: token ?? t('group.bots.tokenPlaceholder'), root: botApiRoot(getSupabaseUrl()), interpolation: { escapeValue: false } }
  // A product has only the parts it needs: dot holds the key itself, and only the general text adapts to the platform.
  const part = (key: 'vault' | 'timeout' | 'solo' | 'keep' | 'online' | 'check') => t(`group.bots.guide.${product}.${key}`, { ...values, defaultValue: '' })
  return t('group.bots.instructions', { ...values, vault: part('vault'), timeout: part('timeout'), solo: part('solo'), keep: part('keep'),
    online: part('online'), check: part('check') })
}

/** Bots this viewer may manage: its creator only (rename, picture, key, switch, delete). */
export const isOwnBot = (bot: Pick<GroupBot, 'ownerUserId'>, viewer: string | null | undefined) => !!viewer && bot.ownerUserId === viewer

/**
 * 新建机器人: create first, then its bio and picture. Once the bot exists, the bot (and its key, shown only once) is the
 * result; a failed bio or picture comes back beside it, never in place of it (a second Create would make a second bot).
 */
export async function createThenDescribe<Bot extends { id: string }>(create: () => Promise<Bot>,
  describe: ((botId: string) => Promise<unknown>)[]): Promise<{ bot: Bot; describeError: unknown }> {
  const bot = await create()
  try {
    for (const step of describe) await step(bot.id)
    return { bot, describeError: null }
  } catch (describeError) {
    return { bot, describeError }
  }
}
