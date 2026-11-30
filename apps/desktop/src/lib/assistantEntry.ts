// 入口:人碰到个人助理的每一个入口 —— 通知、聊天里的链接、通讯录 / 资料页打开它的私聊、设置里那几条链接、任务的链接 —— 都问这里
// **一个**判断。The assistant is retired (gugu-dev#1708): no entry leads to its App and nothing sends a person to set one up.
// An assistant someone already has is an ordinary agent: its chat opens as any chat.
import { useSyncExternalStore } from 'react'
import { appState } from '../session/renderer/lib/stores/app-state'
import { readAssistantShellBridge, type AssistantShellSnapshot } from './assistantShellBridge'
import { openLinkTarget } from './guguLinks'
import { platform } from '../platform'
import { UI_EVENTS } from './uiEvents'

/** 产品自己的助理 App(GUYI-AI/gugu-assistant):两端同一个常量(assistant-entry.ts)。 */
import { ASSISTANT_APP_ID } from '../session/shared/extensions/assistant-entry'
export { ASSISTANT_APP_ID }

/**
 * - `chat`:和自己助理的那条私聊照任何一条对话打开。
 * - `setup`:没有助理:没有地方可去。
 * - `wait`:还在读它是谁 / 读不到:不动。
 */
export type AssistantEntryTarget =
  | { kind: 'chat'; chatId: string }
  | { kind: 'setup' }
  | { kind: 'wait' }
const WAIT: AssistantEntryTarget = Object.freeze({ kind: 'wait' })
const SETUP: AssistantEntryTarget = Object.freeze({ kind: 'setup' })

/** 唯一的判断。 */
export function decideAssistantEntry(shell: Pick<AssistantShellSnapshot, 'assistantState' | 'chatId' | 'ownerId'> | null): AssistantEntryTarget {
  if (!shell?.ownerId) return WAIT
  if (shell.assistantState === 'found' && shell.chatId) return { kind: 'chat', chatId: shell.chatId }
  return shell.assistantState === 'none' ? SETUP : WAIT
}

/** 此刻的判断(读壳的助理快照)。命令里一刻的判断;画的用 `useAssistantEntryTarget`。 */
export function readAssistantEntryTarget(): AssistantEntryTarget {
  return decideAssistantEntry(readAssistantShellBridge()?.getSnapshot() ?? null)
}

const subscribe = (listener: () => void): (() => void) => readAssistantShellBridge()?.subscribe(listener) ?? (() => undefined)

/** 同一个判断,跟着壳的助理快照变。 */
export function useAssistantEntryTarget(): AssistantEntryTarget {
  const key = useSyncExternalStore(subscribe, () => JSON.stringify(readAssistantEntryTarget()))
  return JSON.parse(key) as AssistantEntryTarget
}

/** 每个入口都走这一下:有助理 = 打开和它的私聊(照任何一条对话,经链接那条路)。 */
export function openAssistantEntry(): void {
  const target = readAssistantEntryTarget()
  if (target.kind === 'chat') void openLinkTarget({ kind: 'chat', chatId: target.chatId }).catch(() => undefined)
}

/**
 * Open the user's connector management from the desktop shell.
 */
export function openInstalledConnectors(deviceId?: string): boolean {
  if (!platform.capabilities.sessionHost) return false
  window.dispatchEvent(new Event(UI_EVENTS.closeSettings))
  window.dispatchEvent(new Event(UI_EVENTS.sessionpageReveal))
  appState.navigation.navigate('apps', {
    location: { tab: 'connectors', installed: { direct: true, ...(deviceId ? { deviceId } : {}) } },
  })
  return true
}

/** The assistant's own pages a route of the shell's names (what Settings' 咕咕 group held): its settings, its connected apps. */
export type AssistantInAppPage = 'settings' | 'connected-apps'

/**
 * Every route of the shell's own that used to open Settings' 咕咕 group (its 资料, its 连接应用: a notification, a connection
 * prompt, an old section link): the assistant's chat as any chat; with no assistant, 连接应用 is the person's installed
 * connectors and 资料 goes nowhere. Answers whether it went anywhere.
 */
export function openAssistantPageInApp(page: AssistantInAppPage): boolean {
  const target = readAssistantEntryTarget()
  if (target.kind === 'chat') {
    void openLinkTarget({ kind: 'chat', chatId: target.chatId }).catch(() => undefined)
    return true
  }
  return target.kind === 'setup' && page === 'connected-apps' && openInstalledConnectors()
}
