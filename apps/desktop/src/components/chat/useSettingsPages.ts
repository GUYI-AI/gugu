import { useCallback, useRef } from 'react'
import { useWorkspace } from '@/lib/workspace/workspace'
import { usePanelScroll } from '../../hooks/usePanelScroll'

// @@@6418 群聊设置抽屉 = 一个页面栈。成员相关的一切(看、找、邀请、改角色、移出、收听模式)归群成员面板(与 👥 同一个
// MemberListPanel),一级页只留一行入口 ⇒ 不再有第二份名单(#2178 的头像网格)与第二套成员操作。一级页:群资料 / 成员入口 /
// 公告·规则·描述 / 聊天(查找·通知·置顶·清空,与单聊同一份) / 群管理入口 / 离开·解散。群成员、群公告、群管理(仅群主/管理员)、
// 规则、描述各是一页,页头同一个、返回回上一层;打开时的那一页没有上一层。所有改动即时生效,没有底部「保存」。
// #3934 群管理下面:Webhook 列表('webhooks')与每个 Webhook 一页(`webhook:<id>`)。
type WebhookPage = `webhook:${string}`
/** The Webhook list and each webhook's page: under a group's management, and in a topic's details. */
export type WebhooksPage = 'webhooks' | WebhookPage
export type ManagePage = 'manage' | WebhooksPage
// gugu-dev#2745 群机器人:列表('bots')、一个机器人的设置(`bot:<id>`)、它的接入页(`bot-connect:<id>`);群里的人都进得来。
export type BotPage = 'bots' | `bot:${string}` | `bot-connect:${string}`
type SettingsPage = 'main' | 'members' | 'announcement' | 'rules' | 'description' | 'folders' | ManagePage | BotPage
/** Where the group info can be opened (its members' button, a webhook's message card, a bot's profile card). */
export type OpenablePage = 'main' | 'members' | 'announcement' | WebhookPage | `bot:${string}`

export const webhookPage = (webhookId: string): WebhookPage => `webhook:${webhookId}`
export const webhookIdOf = (page: SettingsPage): string | null => (page.startsWith('webhook:') ? page.slice('webhook:'.length) : null)
export const botPage = (botId: string, connect = false): BotPage => (connect ? `bot-connect:${botId}` : `bot:${botId}`)
export const isBotPage = (page: string): page is BotPage => page === 'bots' || page.startsWith('bot:') || page.startsWith('bot-connect:')
export const isWebhooksPage = (page: SettingsPage): page is WebhooksPage => page === 'webhooks' || webhookIdOf(page) !== null
export const isManagePage = (page: SettingsPage): page is ManagePage => page === 'manage' || isWebhooksPage(page)

// Opened at a webhook, the way back walks its list and the group management above it.
// Opened at a bot's settings, the way back walks the group's bots.
const openedAt = (page: OpenablePage): SettingsPage[] => (webhookIdOf(page) ? ['main', 'manage', 'webhooks', page]
  : page.startsWith('bot:') ? ['main', 'bots', page] : [page])

/**
 * @@@details-pages - a chat's details as a page stack (the group info, the topic details): where it was opened, then what
 * was walked into. `bottom` is where it opens, with nothing to go back past; another open of the tab (`opening`, the
 * tab's `at`) starts over there. The stack is in the chat's workspace node (`details`): the same open of the tab after a
 * restart shows the page it was left on. One rule for every chat kind.
 */
export function useDetailsPages<P extends string>(chatId: string, opening: number | undefined, bottom: readonly P[]) {
  const [kept, keep] = useWorkspace<{ opening?: number; pages: P[] } | null>(['chats', chatId], 'details', null)
  const pages = kept && kept.opening === opening && kept.pages.length ? kept.pages : bottom
  const pagesRef = useRef(pages)
  pagesRef.current = pages
  const walk = useCallback((next: P[]) => keep({ opening, pages: next }), [keep, opening])
  const push = useCallback((next: P) => walk([...pagesRef.current, next]), [walk])
  const pop = useCallback(() => { if (pagesRef.current.length > 1) walk(pagesRef.current.slice(0, -1)) }, [walk])
  return { page: pages[pages.length - 1], push, pop, canPop: pages.length > 1 }
}

/** The group info's pages: opened at `initialPage` (the members' button: their list), that page is the bottom. */
export function useSettingsPages(chatId: string, initialPage: OpenablePage, opening: number | undefined) {
  const stack = useDetailsPages<SettingsPage>(chatId, opening, openedAt(initialPage))
  const attachScroll = usePanelScroll(`${chatId}:${stack.page}`)
  return { ...stack, attachScroll }
}
