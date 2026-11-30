// #7199 「助理」App 两棵树之间的桥(形制同 identityDirectoryBridge:window 上一个对象 + getSnapshot / subscribe)。
//
// 「助理」是会话页的一个视图(左栏一格,与资源库同形),而它要用的几样东西住在咕咕壳那棵树里:云电脑的状态、
// 通讯录里的个人助理、设置里的聊天渠道 / 设备授权页 / 云电脑开关。两棵树是同一个 document 里各自的 React 根,
// 壳的 context 到不了会话页。于是:
//   · 壳 → 会话页:壳把「此刻的样子」发布在这里(有没有云电脑、它的状态、个人助理是谁、主人叫什么);
//   · 会话页 → 壳:会话页在自己页面上留一个空格子(slot),壳把自己的组件 portal 进去 —— 格子登记在公共的
//     lib/shellSlots.ts(键 `assistant:<格>`),这些组件照旧在壳的 context 里跑,❌ 在会话页里另写一份。
// 桥只由壳装(AssistantShellHost 挂上时);会话页 bundle 只读写 window 上那一个对象,❌ 自己装(会装上一个永远空的副本)。
import type { CloudComputerSnapshot } from '@gugu/core/cloud/cloudComputer'
import type { AssistantHomePlace } from './assistantHome'
import type { AgentType } from '@gugu/core/agentTypes'

export type AssistantShellAssistant = {
  id: string
  display_name: string
  avatar: string | null
  created_at: string | null
  agent_type?: AgentType | null
}

/**
 * 新用户第一次打开 = 给它安家(owner 10-16:欢迎 → 起名、选主题色 → 你的称呼和基本信息 → 安家 → 连几个常用应用(可跳过)→ 进 App,它先开口)。
 * 'shell' = 欢迎到安家那几步(壳画进 `onboarding` 格子:要会员档、建 agent、管家);'connect' = 连应用(会话页画,要它家那台的集成);
 * 'ready' = 一切就绪那一页。null = 不在引导里(早就有它了 / 走完了)。
 */
export type AssistantSetupStep = 'shell' | 'connect' | 'ready'

export type AssistantShellSnapshot = {
  /** 管家说这里能开云电脑(会员一键领取、住云上)。false = 只能装在自己的电脑上。 */
  cloudAvailable: boolean
  /** 这台能当它的家(桌面版:有本机运行时)。网页 / 手机 = false。 */
  canHostHere: boolean
  cloud: CloudComputerSnapshot | null
  /** 读管家状态失败的那一类(网络 / 拒绝……);null = 没失败。 */
  loadError: string | null
  assistant: AssistantShellAssistant | null
  /**
   * 认它的那一次读库(lib/myAssistant.ts)读到了什么:found = 找到且通讯录里有它;loading = 还在读 / 通讯录还没跟上;
   * none = 这台云电脑上没有标记为助理的 agent;unreadable = 读失败(≠ 没有,页面照实说读不到)。
   */
  assistantState: 'found' | 'loading' | 'none' | 'unreadable'
  ownerName: string | null
  deviceCount?: number
  /** 主人(登录的那个人)的 id 与头像:记忆页「关于你」那几行用他自己的头像打头。没登录 / 还没读到 = 不给。 */
  ownerId?: string | null
  ownerAvatar?: string | null
  /** 和它的那条私聊(还没认出来 = null):「今天」页读这条私聊文件夹里的 today.json。 */
  chatId: string | null
  chatReadFailed?: boolean
  /** 它住哪(云上 / 某台电脑);还没有它、还认不出 = null。 */
  home: AssistantHomePlace | null
  setup: AssistantSetupStep | null
  /**
   * 是不是会员(会员一键领取住云上;非会员装在自己的电脑):最左栏顶上那一格在「还没有咕咕」时按它写悬停提示
   * (领取你的咕咕 / 创建你的咕咕)。null = 还没读到 / 读不到(❌ 当成非会员)。
   */
  member: boolean | null
  /** 正在给它安家(云上正在开 / 本机正在建):入口那一格画转圈,❌ 画成坏掉或「没有」。 */
  preparing: boolean
  /** #1931 住这台电脑的它在等自己的规则(助理 App 正在装):已经有它也画转圈,它的会话等规则到了才开。 */
  rulesPending?: boolean
}

/** 壳往会话页里画的那几格(在 lib/shellSlots.ts 里登记为 `assistant:<格>`)。新增一格 = 这里加一个名字,壳那一侧配一个组件。 */
export type AssistantShellSlot = 'onboarding' | 'chat' | 'file-preview' | 'connectors' | 'connectors-device' | 'connectors-other' | 'settings'

// 连接应用复用全局设置的同一个组件,在助理资料页直接展开;聊天工具与状态仍走设置。
// ⚠ 'connectors-device' / 'connectors-other' 只为「助理安家」的 assistant-capabilities.tsx(安好家之后的「连应用」一步,设置重做把它删了)暂时编得过,
// 总分支把两边对齐时一起去掉(那一步该用设置里的连接应用)。

export interface AssistantShellBridge {
  getSnapshot(): AssistantShellSnapshot | null
  subscribe(listener: () => void): () => void
}

export const ASSISTANT_SHELL_BRIDGE_KEY = '__GUGU_ASSISTANT_SHELL__' as const

type BridgeWindow = Window & { [ASSISTANT_SHELL_BRIDGE_KEY]?: AssistantShellBridge }

let current: AssistantShellSnapshot | null = null
const listeners = new Set<() => void>()

const bridge: AssistantShellBridge = {
  getSnapshot: () => current,
  subscribe: (listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

/** 壳:装桥(幂等)。 */
export function installAssistantShellBridge(w: Window = window): void {
  const target = w as BridgeWindow
  if (target[ASSISTANT_SHELL_BRIDGE_KEY] !== bridge) target[ASSISTANT_SHELL_BRIDGE_KEY] = bridge
}

/** 壳:发布此刻的样子(没变就不通知)。 */
export function publishAssistantShell(snapshot: AssistantShellSnapshot): void {
  if (current && sameSnapshot(current, snapshot)) return
  current = snapshot
  for (const listener of listeners) listener()
}

function sameSnapshot(a: AssistantShellSnapshot, b: AssistantShellSnapshot): boolean {
  return (
    a.cloudAvailable === b.cloudAvailable &&
    a.canHostHere === b.canHostHere &&
    a.setup === b.setup &&
    JSON.stringify(a.home) === JSON.stringify(b.home) &&
    a.loadError === b.loadError &&
    a.deviceCount === b.deviceCount &&
    a.ownerName === b.ownerName &&
    a.assistantState === b.assistantState &&
    a.chatId === b.chatId && a.chatReadFailed === b.chatReadFailed &&
    // #1925 只差会员档、正在安家、换了账号的那一份也是新的:从前漏比,读到会员档 / 开始安家 / 换号后桥上一直是旧的。
    a.member === b.member && a.preparing === b.preparing && a.ownerId === b.ownerId && a.ownerAvatar === b.ownerAvatar &&
    // #1931 等不等自己的规则也要比:漏了,只变这一项的那一份被吞,栏顶那一格一直不转圈(或一直转)。
    (a.rulesPending ?? false) === (b.rulesPending ?? false) &&
    JSON.stringify(a.cloud) === JSON.stringify(b.cloud) &&
    JSON.stringify(a.assistant) === JSON.stringify(b.assistant)
  )
}

/** 会话页:读 window 上那一个桥;壳还没装上 = null(会话页先于壳挂上的那一瞬)。 */
export function readAssistantShellBridge(w: Window | undefined = typeof window === 'undefined' ? undefined : window): AssistantShellBridge | null {
  return w ? (w as BridgeWindow)[ASSISTANT_SHELL_BRIDGE_KEY] ?? null : null
}

/** 助理这一格在公共格子表里的键。 */
export const assistantSlotKey = (slot: AssistantShellSlot) => `assistant:${slot}`
