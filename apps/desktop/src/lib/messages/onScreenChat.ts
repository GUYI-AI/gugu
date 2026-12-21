import { useEffect, useState, useSyncExternalStore } from 'react'
import { platform } from '@/platform'

// 人眼前的那条会话 = 壳报「摆在屏幕上」∧ App 在前台。选中(activeChatId)在人走开之后仍留着,不能当「在看」。
// 报的不止一处(对话页、「助理」App 里那条私聊 #7199、屏上几块对话、单独成窗的对话);按报的那一方各记一格,❌ 一个全局格互相盖。
// 各记着它画在哪个 document 里(主窗 / 一扇子窗):「当前那一个」认焦点所在的那扇窗。
const shownByReporter = new Map<object, { chatId: string; doc: Document | null }>()
// 首次宿主答复异步到达;答复之前没有「已确认前台」的资格。
let appActive = false
const listeners = new Set<() => void>()
let stopWatching: (() => void) | null = null

export function subscribeAppActive(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    let current = true
    const stop = watchAppActive((next) => {
      if (!current) return
      appActive = next
      for (const notify of listeners) notify()
    })
    stopWatching = () => { current = false; stop() }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopWatching?.()
      stopWatching = null
      appActive = false // 下次订阅重新等宿主答复,不沿用上次的前台值。
    }
  }
}

const seen = new Set<(chatIds: readonly string[]) => void>()
/** These conversations just came before the person: put on screen, or the app came to the front with them on it. */
export function onChatsSeen(listener: (chatIds: readonly string[]) => void): () => void {
  seen.add(listener)
  const stop = subscribeAppActive(() => { if (appActive) listener([...shownByReporter.values()].map(shown => shown.chatId)) })
  return () => { stop(); seen.delete(listener) }
}

/**
 * 「当前那一个」对话(回前台先补拉谁、搜索默认搜谁):焦点所在那扇窗里最后报的那个;哪扇都没有焦点 = 最后报的那个。
 * 「人看没看见」不用它,用 isChatOnScreen(摆着的每一个都算)。
 */
export function chatOnScreen(): string | null {
  if (!appActive) return null
  let shown: string | null = null
  let focused: string | null = null
  for (const { chatId, doc } of shownByReporter.values()) {
    shown = chatId
    if ((doc ?? document).hasFocus()) focused = chatId
  }
  return focused ?? shown
}

/**
 * 这条会话此刻在不在人眼前:屏上能同时摆几块对话(会话页一屏几块)、单独开在窗里的,哪一块摆着都算 ——
 * 咕咕任一扇窗在前台,摆着的对话都算看见了(刘威、yangchichi 12-01)。
 */
export function isChatOnScreen(chatId: string): boolean {
  return appActive && isChatShown(chatId)
}

/** 这条会话此刻摆没摆在界面上,不论 App 在不在前台:人一回来就看得见它(比如那里一条发送失败的行)。 */
export function isChatShown(chatId: string): boolean {
  return [...shownByReporter.values()].some((shown) => shown.chatId === chatId)
}
/** 与会话是否上报无关的同一份宿主前后台真值,供会话页的项目格子复用。 */
export function isAppActive(): boolean { return appActive }

// 前后台只信宿主:安卓「后台守着」让页面在后台仍是 visible。宿主不报时退回 visibilityState。
function watchAppActive(listener: (active: boolean) => void): () => void {
  if (platform.subscribeAppActive) return platform.subscribeAppActive(listener)
  const sync = (): void => listener(document.visibilityState === 'visible')
  sync()
  document.addEventListener('visibilitychange', sync)
  return () => document.removeEventListener('visibilitychange', sync)
}

export function useAppActive(): boolean {
  return useSyncExternalStore(subscribeAppActive, isAppActive)
}

/** Keep the host's answer coming for isAppActive / chatOnScreen readers, without re-rendering on it. */
function useWatchAppActive(): void {
  useEffect(() => subscribeAppActive(() => {}), [])
}

/** 壳报此刻摆在屏幕上的会话。只报,不订前后台:要「人此刻在看吗」的组件自己 useAppActive —— 壳根一订,
 * 窗口每回一次前台整个壳连同藏着的通讯录、消息列表都重渲一遍。`doc`:它画在哪个 document 里(单独成窗的那扇);不给 = 主窗。 */
export function useReportChatOnScreen(shown: string | null, doc: Document | null = null): void {
  const [reporter] = useState(() => ({}))
  useWatchAppActive()
  useEffect(() => {
    if (!shown) return
    shownByReporter.set(reporter, { chatId: shown, doc })
    if (appActive) for (const listener of seen) listener([shown])
    return () => { shownByReporter.delete(reporter) }
  }, [reporter, shown, doc])
}
