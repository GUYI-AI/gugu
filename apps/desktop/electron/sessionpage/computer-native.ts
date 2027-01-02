import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ComputerPageAction } from '../session/main/core/browser/computer-page-view'

// The desktop is shared. No native input or window changes, including with an older Computer Use App.
export type ComputerUse = (tool: 'list_apps' | 'list_windows' | 'get_window_state', args: Record<string, unknown>, signal: AbortSignal) => Promise<CallToolResult>
type NativeName = { name: string } | { windowId: number }
interface Bounds { x: number; y: number; width: number; height: number }
interface Window { window_id: number; pid: number; app_name?: string; title?: string; layer?: number; is_on_screen?: boolean; on_current_space?: boolean; z_index?: number | null; bounds?: Bounds }

export const NATIVE_READ_ONLY = 'This desktop is shared. Native windows are read-only because input could interrupt the person or submit their edits. Nothing was sent. Do not retry or switch windows. Ask the person to do it.'

const textOf = (result: CallToolResult) => result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
const BEHIND = 'Never bring the window forward or use a script to work around this refusal. Ask the person instead.'
const FOREGROUND = /delivery_mode|foreground|bring_to_front|start_minimized/i
function withoutForeground(text: string) {
  let dropped = false
  const lines = text.split('\n').map(line => line.split(/(?<=[.!?])\s+/).filter(sentence => !(FOREGROUND.test(sentence) && (dropped = true))).join(' '))
  return dropped ? [...lines.filter(Boolean), BEHIND].join('\n') : text
}
/** The driver's words name its own tools and options; an agent has only these words. */
const inOurWords = (text: string) => withoutForeground(
  text.replace(/\bget_window_state\b(\([^)]*\))?/g, /screenshot/.test(text) ? 'getScreenshot()' : 'getAXState()'),
)
async function said(call: Promise<CallToolResult>) {
  const result = await call
  if (result.isError) throw new Error(inOurWords(textOf(result)) || 'Computer Use refused this')
  return result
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
 * it is what the target shows. Floating panels stay below 101; a tooltip is above it, and is lower than any menu.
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
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('Computer Use driver is not downloaded')) {
      return 'The Computer Use driver is not downloaded. Use cua.getApp(name) to prepare it for reading an already open app. Web tabs do not need it.'
    }
    return `${message} (Only this computer's own software needs that. Web tabs and Apps' pages work without it.)`
  }
}

// A name selects an existing window. Launching or reopening the app could change focus.
export async function nativeWindow(use: ComputerUse, wanted: NativeName, signal: AbortSignal) {
  // Explicit native access may prepare the driver. The general getState() must never wait for that.
  await said(use('list_apps', {}, signal))
  signal.throwIfAborted()
  const windows = windowsIn(await said(use('list_windows', {}, signal)))
  const matches = windows.filter(one => 'name' in wanted
    ? one.app_name?.toLowerCase() === wanted.name.toLowerCase()
    : one.window_id === wanted.windowId)
  const window = matches[0]
  if (!window) throw new Error('That window is not open. Ask the person to open it, then read cua.getState().')
  if (matches.length !== 1 || !Number.isSafeInteger(window.pid) || window.pid <= 0 || !Number.isSafeInteger(window.window_id) || window.window_id <= 0) {
    throw new Error('No unique window. Read cua.getState() and select an existing window by windowId.')
  }
  const target = { pid: window.pid, window_id: window.window_id }
  let lastOutline: number | undefined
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
    if (lastOutline === target.window_id) lastOutline = undefined
    const parts = (read.structuredContent as { elements?: { role?: string; frame?: { x: number; y: number; w: number; h: number } }[] } | undefined)?.elements ?? []
    const found = parts.some(({ role, frame }) => role === 'AXSheet' && frame && placeOf({ ...frame, width: frame.w, height: frame.h }) === at)
    sheets.set(sheet.window_id, { at, ours: found })
    return found
  }
  async function popup(signal: AbortSignal) {
    const over = mayBeOver(listedIn(await said(use('list_windows', { pid: target.pid }, signal))), target.window_id)
    for (const one of over) {
      if (one.layer) return one
      // A sheet of another document in the same app does not belong to this window.
      if ((await shape(one.window_id, signal))?.sheet && await ours(one, signal) && !await twinned(one, over, signal)) return one
    }
    return undefined
  }
  /** If the same frame could be either document's sheet, read neither. */
  async function twinned(sheet: Window, over: Window[], signal: AbortSignal) {
    for (const other of over) {
      if (other !== sheet && !other.layer && placeOf(other.bounds!) === placeOf(sheet.bounds!) && (await shape(other.window_id, signal))?.sheet) return true
    }
    return false
  }
  const current = async (signal: AbortSignal) => (await popup(signal))?.window_id ?? target.window_id

  async function outline(full: boolean, signal: AbortSignal) {
    const seen = await current(signal)
    const since = lastOutline === seen && !full ? { since: 'latest' } : {}
    const read = (window_id: number, more: object) => said(use('get_window_state', { pid: target.pid, window_id, include_screenshot: false, ...more }, signal))
    let result = await read(seen, since)
    // A system menu names nothing in its own window: the driver says whose parts hold its items.
    const host = seen === target.window_id ? undefined : (result.structuredContent as { ax_host_window_id?: number } | undefined)?.ax_host_window_id
    if (host !== undefined) result = await read(host, {})
    const snapshot = (result.structuredContent as { snapshot_id?: string } | undefined)?.snapshot_id
    lastOutline = (snapshot || 'since' in since) ? seen : undefined
    const shaped = host === undefined ? shapeOf(result) : undefined
    if (shaped) shapes.set(seen, shaped)
    const parts = outlineOf(result) || ('since' in since ? 'No changes.' : 'This window names none of its parts. Read its picture with getScreenshot().')
    if (seen === target.window_id) return parts
    if (shapes.get(seen)?.filePanel) return `A system file panel is open over the window.\n${parts}`
    if (shapes.get(seen)?.sheet) return `A sheet is open over the window. This is the sheet:\n${parts}`
    return `A popup of this app is open over the window. ${host === undefined ? 'This is the popup:' : 'It is a system menu:'}\n${parts}`
  }

  // Deny before even resolving a popup. No point, token, previous read or retry can confer exclusive input.
  async function act(action: ComputerPageAction, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted()
    if (action.kind === 'ax') return outline(action.full, signal)
    if (action.kind !== 'picture') throw new Error(NATIVE_READ_ONLY)
    const window_id = await current(signal)
    const result = await said(use('get_window_state', { pid: target.pid, window_id, include_accessibility_tree: false }, signal))
    const image = result.content.find(part => part.type === 'image'), words = outlineOf(result)
    if (!image) throw new Error('The window gave no picture')
    return words ? { image: image.data, words } : image.data
  }
  return { title: window.title || window.app_name || '', kind: 'software', act }
}
