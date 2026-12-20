import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { botApiRoot, type GroupBot } from '@gugu/core/cloud/groupBots'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { formatRelativeTime } from '@/i18n/format'

export { GROUP_BOT_LIMIT, GROUP_BOT_NAME_MAX, GROUP_BOT_ORIGIN_MAX, type GroupBot, type MyBot } from '@gugu/core/cloud/groupBots'

// gugu-dev#2745 群机器人在 App 里怎么说:接通状态、取消息那一行、接入说明、消息走到哪一步。读写在 components/chat/useGroupBots。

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

const BOT_KEEP_MS = 24 * 60 * 60 * 1000

/**
 * `<bot>:<step>` for each bot my message woke: waiting (等X来取), taken (X已取走: its read position passed the message,
 * which is how getUpdates confirms), expired (not fetched in the 24 hours the Bot API keeps it). A bot seated again after
 * the message (removed, added back) has a new read position that says nothing about it: no step (`joins`, as the
 * message's recipients count them).
 */
export function botStepsOf(msg: MessageItem, bots: ReadonlySet<string>, readSeqs: Readonly<Record<string, number>>,
  joins: Readonly<Record<string, number>> | undefined, now: number): string | undefined {
  if (!bots.size || msg.seq <= 0 || msg.retracted_at || !msg.wakes) return undefined
  const steps = msg.wakes.filter((agentId) => bots.has(agentId) && (joins?.[agentId] ?? -1) < msg.seq).map((botId) => {
    const step = (readSeqs[botId] ?? 0) >= msg.seq ? 'taken' : now - Date.parse(msg.created_at) > BOT_KEEP_MS ? 'expired' : 'waiting'
    return `${botId}:${step}`
  })
  return steps.length ? steps.join(',') : undefined
}

/** It woke someone, and only bots: its bubble says their steps instead of a read ring. */
export const wakesOnlyBots = (msg: Pick<MessageItem, 'wakes'>, bots: ReadonlySet<string>) =>
  !!msg.wakes?.length && msg.wakes.every((agentId) => bots.has(agentId))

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
