import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComputerPageAction } from '../session/main/core/browser/computer-page-view'

/**
 * One call of the Computer Use App's program, made as this session. What guards a person's software stays in the App:
 * Stop, what it refuses to touch, and the system's own permissions.
 */
export type ComputerUse = (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<CallToolResult>
type NativeName = { name: string } | { windowId: number }
interface Window { window_id: number; pid: number; app_name?: string; title?: string; layer?: number; is_on_screen?: boolean; on_current_space?: boolean }

const BUTTONS = { left: 'click', right: 'right_click', middle: 'click' } as const
const modifier = (name: string) => ({ control: 'ctrl', meta: 'cmd', command: 'cmd', super: 'cmd', option: 'alt' })[name] ?? name
const keyName = (name: string) => ({ enter: 'return', esc: 'escape' })[name] ?? name.replace(/^arrow/, '')

const textOf = (result: CallToolResult) => result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
/** The driver offers to bring a window forward when background input may not have landed. Here nothing may come forward. */
const BEHIND = 'If it did not land, look again with getScreenshot(). Never bring the window forward or work it with osascript, System Events, cliclick or another script: they take the keyboard and mouse the person is using. Ask the person instead.'
const FOREGROUND = /delivery_mode|foreground|bring_to_front/i
function withoutForeground(text: string) {
  let dropped = false
  const lines = text.split('\n').map(line => line.split(/(?<=[.!?])\s+/).filter(sentence => !(FOREGROUND.test(sentence) && (dropped = true))).join(' '))
  return dropped ? [...lines.filter(Boolean), BEHIND].join('\n') : text
}
/** The driver's words name its own tools and options; an agent has only these words. */
const inOurWords = (text: string) => /\bstart_minimized\b/.test(text)
  ? 'It is not open, and Windows would not start it behind what the person is in; nothing was started. Ask the person to open it, wait for them, then find its window with cua.getState().'
  : withoutForeground(text.replace(/\bget_window_state\b(\([^)]*\))?/g, /screenshot/.test(text) ? 'getScreenshot()' : 'getAXState()'))
async function said(call: Promise<CallToolResult>) {
  const result = await call
  if (result.isError) throw new Error(inOurWords(textOf(result)) || 'Computer Use refused this')
  return result
}
/** Background input reaches only a window that is open on the desktop the person is on. */
const UNREACHABLE = /off_space_or_ax_unresolved|not among the process's current AXWindows/
/** `windows` is the target's windows listed again, or undefined when the listing said nothing: then only a new read can tell. */
function unreachable(app: string, windows: Window[] | undefined, windowId: number) {
  const window = windows?.find(one => one.window_id === windowId)
  const where = windows && !window ? `${app}的窗口关掉了：请先打开它的窗口（点一下程序坞里的${app}）`
    : window?.on_current_space === false ? `${app}的窗口在另一个桌面或全屏里：请把它退出全屏，或移到现在这个桌面`
      : window?.on_current_space === true && window.is_on_screen === false ? `${app}的窗口被最小化或隐藏了：请把它打开在现在这个桌面` : null
  return where
    ? `Background input cannot reach this window. Nothing was sent. Tell the person, in these words: 「${where}，我就能在后台接着操作，不占你的前台。」 Then wait for them. Do not open, move or front it yourself.`
    : `Background input cannot reach this window right now; nothing was sent. Read it again with getAXState(). If this repeats, tell the person what you were doing and ask them to open ${app}'s window on this desktop.`
}
/** The App's program writes for its own tools: what names them, and their tokens, is not for a reader of numbers. */
const outlineOf = (result: CallToolResult) => textOf(result).split('\n')
  .filter(line => !/^(window_id=|element_token |since |no change since |Invalidated snapshots |target:0x|selector:)/.test(line))
  .join('\n').trim().replace(/ \(menus collapsed:.*?\)$/m, '')
const windowsIn = (result: CallToolResult) => ((result.structuredContent as { windows?: Window[] } | undefined)?.windows ?? []).filter(window => !window.layer)

/** What is open in this computer's own software, or why that cannot be said. */
export async function openWindows(use: ComputerUse, signal: AbortSignal) {
  try {
    return windowsIn(await said(use('list_windows', {}, signal))).filter(window => window.title)
      .map(window => ({ app: window.app_name ?? '', title: window.title!, windowId: window.window_id }))
  } catch (error) {
    signal.throwIfAborted()
    return error instanceof Error ? error.message : String(error)
  }
}

/** One window of this computer's software, worked by the same actions as a page. */
export async function nativeWindow(use: ComputerUse, wanted: NativeName, signal: AbortSignal) {
  // Never to the front: the person keeps the window they are in.
  const windows = windowsIn(await said('name' in wanted
    ? use('launch_app', { name: wanted.name, ...(process.platform === 'win32' ? { start_minimized: true } : {}) }, signal)
    : use('list_windows', {}, signal)))
  const found = 'name' in wanted ? windows : windows.filter(window => window.window_id === wanted.windowId)
  const window = found.find(one => one.is_on_screen) ?? found[0]
  if (!window) throw new Error('name' in wanted ? `${wanted.name} has no window yet. Look again with cua.getState().` : 'That window is gone. Look again with cua.getState().')
  const target = { pid: window.pid, window_id: window.window_id }
  let snapshot: string | undefined

  async function outline(full: boolean, signal: AbortSignal) {
    const since = snapshot && !full ? { since: 'latest' } : {}
    const result = await said(use('get_window_state', { ...target, include_screenshot: false, ...since }, signal))
    snapshot = (result.structuredContent as { snapshot_id?: string } | undefined)?.snapshot_id ?? snapshot
    return outlineOf(result) || ('since' in since ? 'No changes.' : 'This window names none of its parts. Look with getScreenshot() and work it by [x, y]: click([x, y]), then typeText(null, text) or pressKey(null, key) at the cursor.')
  }

  async function act(action: ComputerPageAction, signal: AbortSignal): Promise<unknown> {
    const at = (place: number | [number, number]) => {
      if (typeof place !== 'number') return { ...target, x: place[0], y: place[1] }
      if (!snapshot) throw new Error('Read getAXState() before using a number')
      return { element_token: `${snapshot}:${place}` }
    }
    const on = (index: number | [number, number] | null) => index === null ? target : at(index)
    const key = (said: string) => {
      const parts = said === '+' ? ['+'] : said.toLowerCase().split('+').map(part => part.trim())
      return [...parts.slice(0, -1).map(modifier), keyName(parts.at(-1)!)]
    }
    const run = async (tool: string, args: Record<string, unknown>) => {
      const result = await use(tool, args, signal)
      if (result.isError && UNREACHABLE.test(textOf(result))) {
        const listed = (await said(use('list_windows', { pid: target.pid }, signal))).structuredContent as { windows?: unknown } | undefined
        throw new Error(unreachable(window.app_name || window.title || 'This app', Array.isArray(listed?.windows) ? listed.windows as Window[] : undefined, target.window_id))
      }
      return inOurWords(textOf(await said(Promise.resolve(result))))
    }
    switch (action.kind) {
      case 'ax': return outline(action.full, signal)
      case 'picture': {
        const image = (await said(use('get_window_state', { ...target, include_accessibility_tree: false }, signal))).content.find(part => part.type === 'image')
        if (!image) throw new Error('The window gave no picture')
        return image.data
      }
      case 'click': return run(action.count === 2 && action.button === 'left' ? 'double_click' : BUTTONS[action.button], { ...at(action.at),
        ...(action.button === 'middle' ? { button: 'middle' } : {}), ...(action.keys ? { modifier: key(`${action.keys}+x`).slice(0, -1) } : {}) })
      case 'drag': {
        if (typeof action.from === 'number' || typeof action.to === 'number') throw new Error('In this computer’s software drag between two [x, y] of the picture')
        return run('drag', { ...target, from_x: action.from[0], from_y: action.from[1], to_x: action.to[0], to_y: action.to[1] })
      }
      case 'scroll': return run('scroll', { ...(action.at === null ? target : at(action.at)), direction: action.direction, by: 'page', amount: Math.ceil(action.pages) })
      case 'value': return run('set_value', { ...at(action.index), value: action.text })
      case 'type': return run('type_text', { ...on(action.index), text: action.text })
      case 'key': {
        const keys = key(action.key)
        return keys.length > 1 ? run('hotkey', { ...on(action.index), keys }) : run('press_key', { ...on(action.index), key: keys[0] })
      }
      default: throw new Error('Only a web page or an App’s page can do this')
    }
  }
  return { title: window.title || window.app_name || '', kind: 'software', act }
}
