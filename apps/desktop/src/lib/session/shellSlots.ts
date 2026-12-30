// 会话页里的格子,咕咕壳往里画自己的组件(gugu-dev#181 项目块、对话格子都用)。
//
// 会话页和壳是同一个 document 里各自的 React 根,壳的 context 到不了会话页:会话页在自己页面上留一个空格子
// (DOM 节点)登记在这里,壳把自己的组件 portal 进去 —— 那些组件照旧在壳的 context 里跑(聊天、通讯录、设置……),
// ❌ 在会话页里另写一份。
//
// 格子按字符串认:`chat:<对话 id>` 是画一个对话(对话块)。
// 谁登记了哪种前缀的格,由壳那边认这个前缀的那一处去画;一个键同一时刻只有一个格子。
// 只由壳装(装在 window 上);会话页 bundle 只读写 window 上那一个对象,❌ 自己装(会装上一个永远空的副本)。

import { createContext, useContext } from 'react'
import type { InstructionsNav } from '../../components/agentsettings/instructionsNav'

const SHELL_SLOTS_KEY = '__GUGU_SHELL_SLOTS__' as const

export interface SlotRegistry {
  /** 会话页:这一格的 DOM 节点挂上 / 摘掉(null)。 */
  setSlot(key: string, element: HTMLElement | null, label?: string): void
  /** Presentation text updates through the existing slot notification, without replacing its identity. */
  getSlotLabel?(key: string): string | undefined
  getSlots(): ReadonlyMap<string, HTMLElement>
  subscribeSlots(listener: () => void): () => void
}

interface ShellSlots extends SlotRegistry {
  /** Row mounts change continuously on scroll and have no effect on the other shell surfaces. */
  identityDetails?: SlotRegistry
}

type SlotsWindow = Window & { [SHELL_SLOTS_KEY]?: ShellSlots }

function createSlotRegistry(): SlotRegistry {
  let slots = new Map<string, HTMLElement>()
  const labels = new Map<string, string>()
  const listeners = new Set<() => void>()

  return {
    setSlot: (key, element, label) => {
      if ((slots.get(key) ?? null) === element && labels.get(key) === label) return
      const next = new Map(slots)
      if (element) next.set(key, element)
      else next.delete(key)
      if (element && label !== undefined) labels.set(key, label)
      else labels.delete(key)
      slots = next
      for (const listener of listeners) listener()
    },
    getSlots: () => slots,
    getSlotLabel: key => labels.get(key),
    subscribeSlots: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const registry: ShellSlots = createSlotRegistry()

/** 壳:装上(幂等)。 */
export function installShellSlots(w: Window = window, options?: { identityDetails: boolean }): void {
  if (options?.identityDetails) registry.identityDetails ??= createSlotRegistry()
  const target = w as SlotsWindow
  if (target[SHELL_SLOTS_KEY] !== registry) target[SHELL_SLOTS_KEY] = registry
}

/** 读 window 上那一份;壳还没装上 = null(会话页先于壳挂上的那一瞬)。 */
export function readShellSlots(w: Window = window): ShellSlots | null {
  return (w as SlotsWindow)[SHELL_SLOTS_KEY] ?? null
}

/**
 * 一个 App 的「谁可以使用」(D-30):它画的是聊天列表、花名册和身份,都在壳里(placesOfChats),所以由壳那边
 * components/appBundle/AppGivenSlotHost.tsx 画进来。键里是它要的全部;会话页的 App 设置页只留这一格。
 */
const APP_GIVEN_SLOT_PREFIX = 'app-given:'
export interface AppGivenSlotProps { hostKey: string; extensionId: string; machineName?: string; blocked?: 'off' | 'revoked' }
export const appGivenSlotKey = (props: AppGivenSlotProps) =>
  `${APP_GIVEN_SLOT_PREFIX}${JSON.stringify([props.hostKey, props.extensionId, props.machineName ?? null, props.blocked ?? null])}`
export function appGivenSlotOf(key: string): AppGivenSlotProps | null {
  if (!key.startsWith(APP_GIVEN_SLOT_PREFIX)) return null
  const [hostKey, extensionId, machineName, blocked] = JSON.parse(key.slice(APP_GIVEN_SLOT_PREFIX.length)) as [string, string, string | null, 'off' | 'revoked' | null]
  return { hostKey, extensionId, ...(machineName !== null ? { machineName } : {}), ...(blocked ? { blocked } : {}) }
}

/**
 * 我的智能体「详情」里由壳画的两页(指令、所在的群):会话页的详情只留格子,components/AgentDetailsHost 画进来。
 * 键是字符串,回调和这一页的状态挂在格子节点上。
 */
const AGENT_PAGE_SLOT_PREFIX = 'agent-page:'
export type AgentPage = 'instructions' | 'groups'
export type AgentPageSlotElement = HTMLElement & { agentPage?: { nav: InstructionsNav; onBack: () => void } }
export const agentPageSlotKey = (page: AgentPage, agentId: string) => `${AGENT_PAGE_SLOT_PREFIX}${page}:${agentId}`
export function agentPageSlotOf(key: string): { page: AgentPage; agentId: string } | null {
  if (!key.startsWith(AGENT_PAGE_SLOT_PREFIX)) return null
  const [, page, agentId] = key.split(':') as [string, AgentPage, string]
  return { page, agentId }
}

/** 画一个对话的那种格子(对话块):壳那边 components/ChatSlotHost.tsx 认这个前缀。 */
export const CHAT_SLOT_PREFIX = 'chat:'
export const chatSlotKey = (chatId: string) => `${CHAT_SLOT_PREFIX}${chatId}`

/**
 * 同一个对话在块的页签条上的几格(gugu-dev#181:块里没有群聊头,头上那些东西挪到页签条):
 * `actions` = 右端那排图标(搜索、群文件夹、成员、历史、⋯),`title` = 对话块第一枚页签上的头像和名字,
 * `tabs` = 第一枚页签后面那几枚(开着的话题,和群对话并排成一对)。
 * 和 `chat:` 那格一起由 ChatSlotHost 交给同一个群聊组件,❌ 单独画。
 */
export type ChatPart = 'actions' | 'icon' | 'title' | 'tabs'
export const chatPartSlotKey = (part: ChatPart, chatId: string) => `chat-${part}:${chatId}`

/**
 * 对话块里一枚页签此刻在屏上的那一格(群文件夹、App、文件、话题):会话页的页签引擎留格子,壳把这一枚的内容画进来
 * (components/appSlot/ChatTabHosts.tsx)。只有在屏上的页签有格子。
 */
const CHAT_TAB_SLOT_PREFIX = 'chat-tab:'
export const chatTabSlotKey = (chatId: string, tabId: string) => `${CHAT_TAB_SLOT_PREFIX}${chatId}/${tabId}`

/**
 * 这个对话是不是画在会话页的格子里(对话块,gugu-dev#181):ChatSlotHost 给它包上;不在格子里 = false。
 * 输入框据此换成格子里的排法(「新任务 / 定时任务」在框内底排,能换成会话页那一侧的框);❌ 去 DOM 里找格子猜。
 */
export const InChatSlot = createContext(false)
export const useInChatSlot = () => useContext(InChatSlot)
