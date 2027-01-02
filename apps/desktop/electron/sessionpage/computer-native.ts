import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComputerPageAction } from '../session/main/core/browser/computer-page-view'

/**
 * One call of the Computer Use App's program, made as this session. What guards a person's software stays in the App:
 * Stop, what it refuses to touch, and the system's own permissions.
 */
export type ComputerUse = (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<CallToolResult>
type NativeName = { name: string } | { windowId: number }
interface Bounds { x: number; y: number; width: number; height: number }
interface Window { window_id: number; pid: number; app_name?: string; title?: string; layer?: number; is_on_screen?: boolean; on_current_space?: boolean; z_index?: number | null; bounds?: Bounds }
/** The driver's refusal of a point an app's own list or menu is drawn over: it names that window and the point on the screen. */
interface Covered { code?: string; covering_window?: number; covering_bounds?: Bounds; screen_point?: [number, number] }

const modifier = (name: string) => ({ control: 'ctrl', meta: 'cmd', command: 'cmd', super: 'cmd', option: 'alt' })[name] ?? name
// Click uses cmd on all three drivers. press_key names the platform's system key separately.
const systemKey = process.platform === 'win32' ? 'win' : process.platform === 'linux' ? 'super' : 'cmd'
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
  : withoutForeground(text.replace(/\bget_window_state\b(\([^)]*\))?/g, /screenshot/.test(text) ? 'getScreenshot()' : 'getAXState()')
    .replace(/ \(invoke_menu\)|\binvoke_menu or /g, '').replace(/\bset_value\b/g, 'setValue()'))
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
  .filter(line => !/^(window_id=|element_token |since |no change since |Invalidated snapshots |Screenshot only: snapshot |target:0x|selector:)/.test(line))
  .join('\n').trim().replace(/ \(menus collapsed:.*?\)$/m, '')
const listedIn = (result: CallToolResult) => (result.structuredContent as { windows?: Window[] } | undefined)?.windows ?? []
const windowsIn = (result: CallToolResult) => listedIn(result).filter(window => !window.layer)
/**
 * @@@app-popups - A menu, popup or dialog is often a window of its own above the normal level (macOS: 8 is a modal panel,
 * 101 and up menus and popups; Telegram draws its menus at 1000). A sheet (an Open or Save panel is one) is a normal
 * window in front of its parent. None of them is in the picture or the parts of the window under it, so while one is open
 * it is what the target shows and works. Floating panels stay below 101; a tooltip is above it, and is lower than any menu.
 * These are the windows that may be one, the front one first.
 */
function mayBeOver(windows: Window[], windowId: number) {
  const own = windows.find(one => one.window_id === windowId)
  const near = (a: Bounds, b: Bounds) => a.x < b.x + b.width + 40 && b.x < a.x + a.width + 40 && a.y < b.y + b.height + 40 && b.y < a.y + a.height + 40
  if (!own?.bounds) return []
  return windows.filter(one => (one.layer === 8 || (one.layer ?? 0) >= 101 || (!one.layer && (one.z_index ?? 0) > (own.z_index ?? 0)))
    && one.is_on_screen && one.on_current_space !== false && one.bounds && one.bounds.height >= 40 && near(one.bounds, own.bounds!))
    .sort((a, b) => (b.z_index ?? 0) - (a.z_index ?? 0))
}
const placeOf = ({ x, y, width, height }: Bounds) => [x, y, width, height].map(Math.round).join()
/** A window's first part says when it is a sheet, or the system's file panel: another process draws that one, and points do not reach it. */
function shapeOf(result: CallToolResult) {
  const root = textOf(result).match(/^- \[0\] .*$/m)?.[0]
  return root === undefined ? undefined : { sheet: root.startsWith('- [0] AXSheet'), filePanel: /\bid=(open|save)-panel\b/.test(root) }
}

/** What is open in this computer's own software, or why that cannot be said. */
export async function openWindows(use: ComputerUse, signal: AbortSignal) {
  try {
    return windowsIn(await said(use('list_windows', {}, signal))).filter(window => window.title)
      .map(window => ({ app: window.app_name ?? '', title: window.title!, windowId: window.window_id }))
  } catch (error) {
    signal.throwIfAborted()
    return `${error instanceof Error ? error.message : String(error)} (Only this computer's own software needs that. Web tabs and Apps' pages work without it.)`
  }
}

/** One window of this computer's software, worked by the same actions as a page. */
export async function nativeWindow(use: ComputerUse, wanted: NativeName, signal: AbortSignal) {
  // Never to the front: the person keeps the window they are in.
  const answer = await said('name' in wanted
    ? use('launch_app', { name: wanted.name, ...(process.platform === 'win32' ? { start_minimized: true } : {}) }, signal)
    : use('list_windows', {}, signal))
  // Windows' driver names a launched app's process once, beside its windows, and not on each as `list_windows` does.
  const { pid } = (answer.structuredContent ?? {}) as { pid?: number }
  const windows = windowsIn(answer).map(window => ({ ...window, pid: window.pid ?? pid! }))
  const found = 'name' in wanted ? windows : windows.filter(window => window.window_id === wanted.windowId)
  const window = found.find(one => one.is_on_screen) ?? found[0]
  if (!window) throw new Error('name' in wanted ? `${wanted.name} has no window yet. Look again with cua.getState().` : 'That window is gone. Look again with cua.getState().')
  const target = { pid: window.pid, window_id: window.window_id }
  let snapshot: { id: string; window: number } | undefined
  /** The window of the last read: the window itself, or the popup over it. An [x, y] is a place in that picture. */
  let seen = target.window_id
  const shapes = new Map<number, NonNullable<ReturnType<typeof shapeOf>>>()
  /** Asked once for a window: another read would replace the numbers the agent holds. */
  async function shape(window_id: number, signal: AbortSignal) {
    const known = shapes.get(window_id) ?? shapeOf(await use('get_window_state', { pid: target.pid, window_id, include_screenshot: false, max_elements: 1 }, signal))
    if (known) shapes.set(window_id, known)
    return known
  }
  /** Whose a sheet is, asked once for where it stands: a window's own parts hold its sheets, at their places on the screen. */
  const sheets = new Map<number, { at: string; ours: boolean }>()
  async function ours(sheet: Window, signal: AbortSignal) {
    const at = placeOf(sheet.bounds!)
    const known = sheets.get(sheet.window_id)
    if (known?.at === at) return known.ours
    const read = await said(use('get_window_state', { pid: target.pid, window_id: target.window_id, include_screenshot: false, tree_format: 'elements', query: 'AXSheet' }, signal))
    // That read replaced the numbers the agent held for the window.
    if (snapshot?.window === target.window_id) snapshot = undefined
    const parts = (read.structuredContent as { elements?: { role?: string; frame?: { x: number; y: number; w: number; h: number } }[] } | undefined)?.elements ?? []
    const found = parts.some(({ role, frame }) => role === 'AXSheet' && frame && placeOf({ ...frame, width: frame.w, height: frame.h }) === at)
    sheets.set(sheet.window_id, { at, ours: found })
    return found
  }
  async function popup(signal: AbortSignal) {
    const over = mayBeOver(listedIn(await said(use('list_windows', { pid: target.pid }, signal))), target.window_id)
    for (const one of over) {
      if (one.layer) return one
      // Another normal window of the app, in front, is only over this one when it is this window's own sheet: the app's
      // other windows have sheets too, and what is typed here must not reach theirs.
      if ((await shape(one.window_id, signal))?.sheet && await ours(one, signal) && !await twinned(one, over, signal)) return one
    }
    return undefined
  }
  /** Two sheets at one place cannot be told apart, and one of them is another window's: neither is taken, and what is
   * typed still reaches this window's own sheet through the window. */
  async function twinned(sheet: Window, over: Window[], signal: AbortSignal) {
    for (const other of over) {
      if (other !== sheet && !other.layer && placeOf(other.bounds!) === placeOf(sheet.bounds!) && (await shape(other.window_id, signal))?.sheet) return true
    }
    return false
  }
  const current = async (signal: AbortSignal) => (await popup(signal))?.window_id ?? target.window_id

  async function outline(full: boolean, signal: AbortSignal) {
    seen = await current(signal)
    const since = snapshot && snapshot.window === seen && !full ? { since: 'latest' } : {}
    const read = (window_id: number, more: object) => said(use('get_window_state', { pid: target.pid, window_id, include_screenshot: false, ...more }, signal))
    let result = await read(seen, since)
    // A system menu names nothing in its own window: the driver says whose parts hold its items.
    const host = seen === target.window_id ? undefined : (result.structuredContent as { ax_host_window_id?: number } | undefined)?.ax_host_window_id
    if (host !== undefined) result = await read(host, {})
    const id = (result.structuredContent as { snapshot_id?: string } | undefined)?.snapshot_id ?? snapshot?.id
    snapshot = id ? { id, window: seen } : undefined
    const shaped = host === undefined ? shapeOf(result) : undefined
    if (shaped) shapes.set(seen, shaped)
    const parts = outlineOf(result) || ('since' in since ? 'No changes.' : 'This window names none of its parts. Look with getScreenshot() and work it by [x, y]: click([x, y]), then typeText(null, text) or pressKey(null, key) at the cursor.')
    if (seen === target.window_id) return parts
    if (shapes.get(seen)?.filePanel) return `A system file panel is open over the window. Work it by the numbers here and by keys: input by [x, y] does not reach it.\n${parts}`
    if (shapes.get(seen)?.sheet) return `A sheet is open over the window. This is the sheet:\n${parts}`
    return `A popup of this app is open over the window. ${host === undefined ? 'This is the popup:' : 'It is a system menu: click its items by their numbers here, not by [x, y].'}\n${parts}`
  }

  /** A point on a list or menu drawn over the window goes to that window, which needs a picture of its own first. */
  async function onCover(tool: string, args: Record<string, unknown>, cover: Covered, signal: AbortSignal) {
    const { covering_window, covering_bounds: frame, screen_point: point } = cover
    if (cover.code !== 'target_occluded' || args.x === undefined || covering_window === undefined || !frame || !point) return undefined
    const at = { pid: target.pid, window_id: covering_window }
    const read = await said(use('get_window_state', { ...at, include_accessibility_tree: false }, signal))
    const scale = ((read.structuredContent as { screenshot_width?: number } | undefined)?.screenshot_width ?? frame.width) / frame.width
    const result = await use(tool, { ...args, ...at, x: (point[0] - frame.x) * scale, y: (point[1] - frame.y) * scale }, signal)
    // The picture the point was read off does not show what is over it: say where the input went.
    return result.isError ? result : { ...result, content: [{ type: 'text' as const, text: 'A popup of this app was open over that point; the input went to the popup.' }, ...result.content] }
  }

  async function act(action: ComputerPageAction, signal: AbortSignal): Promise<unknown> {
    const shown = async () => {
      if (seen !== target.window_id && await current(signal) !== seen) throw new Error('That popup has closed or changed; nothing was sent. Look again with getScreenshot().')
      if (shapes.get(seen)?.filePanel) throw new Error('Input by [x, y] does not reach a system file panel; nothing was sent. Read getAXState() and use the numbers there.')
      return { pid: target.pid, window_id: seen }
    }
    const at = async (place: number | [number, number]) => {
      if (typeof place !== 'number') return { ...await shown(), x: place[0], y: place[1] }
      if (!snapshot) throw new Error('Read getAXState() before using a number')
      return { element_token: `${snapshot.id}:${place}` }
    }
    // Input with no place goes where the focus is. A menu or list takes none: the driver refuses keys sent to it, and
    // the window under it hears them (Escape closes the menu, typing goes on in the field). A modal panel or sheet takes it.
    const cursor = async () => {
      const over = await popup(signal)
      return { pid: target.pid, window_id: over && (over.layer ?? 0) < 101 ? over.window_id : target.window_id }
    }
    const on = async (index: number | [number, number] | null) => index === null ? cursor() : at(index)
    const run = async (tool: string, args: Record<string, unknown>) => {
      let result = await use(tool, args, signal)
      // A press that opens a menu does not return while the menu is up, and is reported as failed though it worked.
      if (result.isError && tool === 'click' && /AXUIElementPerformAction/.test(textOf(result))) {
        const now = await current(signal)
        // Something new over the window. One that only closed leaves the window itself, and then the press did fail.
        if (now !== seen && now !== target.window_id) return 'The click opened a menu or popup of the app. Read it with getAXState().'
      }
      if (result.isError) result = await onCover(tool, args, (result.structuredContent ?? {}) as Covered, signal) ?? result
      if (result.isError && UNREACHABLE.test(textOf(result))) {
        const listed = (await said(use('list_windows', { pid: target.pid }, signal))).structuredContent as { windows?: unknown } | undefined
        throw new Error(unreachable(window.app_name || window.title || 'This app', Array.isArray(listed?.windows) ? listed.windows as Window[] : undefined, target.window_id))
      }
      return inOurWords(textOf(await said(Promise.resolve(result))))
    }
    switch (action.kind) {
      case 'ax': return outline(action.full, signal)
      case 'picture': {
        seen = await current(signal)
        const result = await said(use('get_window_state', { pid: target.pid, window_id: seen, include_accessibility_tree: false }, signal))
        const image = result.content.find(part => part.type === 'image'), words = outlineOf(result)
        if (!image) throw new Error('The window gave no picture')
        return words ? { image: image.data, words } : image.data
      }
      case 'click': return run('click', { ...await at(action.at),
        ...(action.button !== 'left' ? { button: action.button } : {}),
        ...(action.count > 1 ? { count: action.count } : {}),
        ...(action.keys ? { modifier: action.keys.toLowerCase().split('+').map(part => modifier(part.trim())) } : {}) })
      case 'drag': {
        if (typeof action.from === 'number' || typeof action.to === 'number') throw new Error('In this computer’s software drag between two [x, y] of the picture')
        return run('drag', { ...await shown(), from_x: action.from[0], from_y: action.from[1], to_x: action.to[0], to_y: action.to[1] })
      }
      case 'scroll': return run('scroll', { ...await on(action.at), direction: action.direction, by: 'page', amount: Math.ceil(action.pages) })
      case 'value': return run('set_value', { ...await at(action.index), value: action.text })
      case 'type': return run('type_text', { ...await on(action.index), text: action.text })
      case 'key': {
        const parts = action.key === '+' ? ['+'] : action.key.toLowerCase().split('+').map(part => part.trim())
        const key = keyName(parts.pop()!)
        const modifiers = parts.map(modifier).map(part => part === 'cmd' ? systemKey : part)
        return run('press_key', { ...await on(action.index), key, ...(modifiers.length ? { modifiers } : {}) })
      }
      default: throw new Error('Only a web page or an App’s page can do this')
    }
  }
  return { title: window.title || window.app_name || '', kind: 'software', act }
}
