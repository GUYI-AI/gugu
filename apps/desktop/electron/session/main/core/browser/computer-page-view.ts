import { nativeImage, type WebContents } from 'electron'
import { z } from 'zod'
import { ariaLines, AXTree, centreOf, readTree, type AXNode } from '../apps/app-check-steps'
import { leasePageProtocol } from './leased-page-protocol'

const index = z.number().int().positive()
const place = z.union([index, z.tuple([z.number().min(0).max(16_384), z.number().min(0).max(16_384)])])
const text = z.string().max(100_000)
/** Everything a script may ask of a page, whole: what is not named here cannot be asked. */
export const computerPageAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('picture') }).strict(),
  z.object({ kind: z.literal('ax'), full: z.boolean() }).strict(),
  z.object({ kind: z.literal('click'), at: place, button: z.enum(['left', 'right', 'middle']).default('left'),
    count: z.number().int().min(1).max(3).default(1), keys: z.string().max(40).optional() }).strict(),
  z.object({ kind: z.literal('drag'), from: place, to: place }).strict(),
  z.object({ kind: z.literal('scroll'), at: place.nullable(), direction: z.enum(['up', 'down', 'left', 'right']),
    pages: z.number().positive().max(50).default(1) }).strict(),
  z.object({ kind: z.literal('value'), index, text }).strict(),
  z.object({ kind: z.literal('select'), index, text, prefix: text.optional(), suffix: text.optional(),
    selection: z.enum(['text', 'cursor_before', 'cursor_after']).default('text') }).strict(),
  z.object({ kind: z.literal('type'), index: index.nullable(), text }).strict(),
  z.object({ kind: z.literal('key'), index: index.nullable(), key: z.string().min(1).max(60) }).strict(),
  z.object({ kind: z.literal('navigate'), url: z.string().min(1).max(16_384) }).strict(),
  z.object({ kind: z.literal('history'), go: z.enum(['back', 'forward', 'reload']) }).strict(),
])
export type ComputerPageAction = z.output<typeof computerPageAction>

type Place = z.output<typeof place>
const MAX_LINES = 1_500
const SETTLE_MS = 3_000
const MODIFIERS: Record<string, number> = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, shift: 8 }
const NAMED: Record<string, { key: string; code: number; text?: string }> = {
  enter: { key: 'Enter', code: 13, text: '\r' }, return: { key: 'Enter', code: 13, text: '\r' }, escape: { key: 'Escape', code: 27 },
  esc: { key: 'Escape', code: 27 }, tab: { key: 'Tab', code: 9 }, backspace: { key: 'Backspace', code: 8 }, delete: { key: 'Delete', code: 46 },
  space: { key: ' ', code: 32, text: ' ' }, up: { key: 'ArrowUp', code: 38 }, down: { key: 'ArrowDown', code: 40 }, left: { key: 'ArrowLeft', code: 37 },
  right: { key: 'ArrowRight', code: 39 }, home: { key: 'Home', code: 36 }, end: { key: 'End', code: 35 }, pageup: { key: 'PageUp', code: 33 },
  pagedown: { key: 'PageDown', code: 34 },
}

/** `ctrl+shift+a`, `Enter`, `ArrowDown`, `F5`: as a person names a chord. */
function chord(said: string) {
  const parts = said === '+' ? ['+'] : said.split('+').map(part => part.trim())
  const last = parts.pop()!
  const modifiers = parts.reduce((bits, part) => {
    const bit = MODIFIERS[part.toLowerCase()]
    if (!bit) throw new Error(`No modifier key "${part}"`)
    return bits | bit
  }, 0)
  const named = NAMED[last.toLowerCase().replace(/^arrow/, '')]
  if (named) return { modifiers, key: named.key, windowsVirtualKeyCode: named.code, text: named.text }
  const f = /^f([1-9]|1[0-2])$/i.exec(last)
  if (f) return { modifiers, key: last.toUpperCase(), windowsVirtualKeyCode: 111 + Number(f[1]), text: undefined }
  if ([...last].length !== 1) throw new Error(`No key "${last}"`)
  return { modifiers, key: last, windowsVirtualKeyCode: last.toUpperCase().charCodeAt(0), text: modifiers & ~8 ? undefined : last }
}

/**
 * One borrowed page, worked by fixed commands. The page protocol stays in here: a script gets numbers, text and
 * pictures, never the debugger, and cannot name a command of its own. `allows` is what the page may show while it is held.
 */
export function computerPageView(page: WebContents, options: {
  ready: Promise<void>; capture(params: Record<string, unknown>): Promise<unknown>; allows?(url: string): boolean
  /** A phone's page: a click is a finger's tap. */
  touch?: boolean
}) {
  const { protocol, cleanup } = leasePageProtocol(page, options)
  let counter = 0
  let shown = new Map<number, { id: number; line: string; node: AXNode }>()
  const turned = () => { shown = new Map() }
  page.on('did-navigate', turned)

  let touching: Promise<unknown> | undefined

  async function act(action: ComputerPageAction, signal: AbortSignal): Promise<unknown> {
    const cdp = (method: string, params: Record<string, unknown> = {}) => protocol.send(method, params, undefined, signal)
    const nodeOf = (id: number) => {
      const found = [...shown.values()].find(row => row.id === id)
      if (!found) throw new Error(`No element ${id} on the page as you last read it. Read getAXState() again.`)
      return found.node
    }
    const pointOf = async (at: Place) => typeof at === 'number' ? centreOf(cdp, nodeOf(at)) : { x: at[0], y: at[1] }
    const mouse = (type: string, params: Record<string, unknown>) => cdp('Input.dispatchMouseEvent', { type, ...params })
    if (options.touch) await (touching ??= cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }))
    const press = async (at: Place, button = 'left', count = 1, modifiers = 0) => {
      if (options.touch && button === 'left') {
        const { x, y } = await pointOf(at)
        for (let tap = 0; tap < count; tap++) {
          await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }], modifiers })
          await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], modifiers })
        }
        return
      }
      const point = { ...await pointOf(at), modifiers }
      await mouse('mouseMoved', point)
      for (let clickCount = 1; clickCount <= count; clickCount++) {
        for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, { ...point, button, clickCount })
      }
    }
    const focus = (id: number) => cdp('DOM.focus', { backendNodeId: nodeOf(id).backendDOMNodeId })
    const onNode = async (id: number, functionDeclaration: string, args: unknown[] = []) => {
      const { object } = await cdp('DOM.resolveNode', { backendNodeId: nodeOf(id).backendDOMNodeId }) as { object: { objectId: string } }
      const reply = await cdp('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration, arguments: args.map(value => ({ value })), returnByValue: true }) as { result: { value?: unknown; description?: string }; exceptionDetails?: unknown }
      if (reply.exceptionDetails) throw new Error(reply.result.description?.split('\n')[0]!.replace(/^Error: /, '') ?? 'The page refused that')
      return reply.result.value
    }
    const key = async (said: string) => {
      const { text: typed, ...event } = chord(said)
      await cdp('Input.dispatchKeyEvent', { ...event, type: typed ? 'keyDown' : 'rawKeyDown', ...(typed ? { text: typed } : {}) })
      await cdp('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
    }
    switch (action.kind) {
      case 'ax': return read(await readTree({ cdp }), action.full)
      case 'picture': return picture(cdp)
      case 'click': {
        const modifiers = action.keys ? action.keys.split('+').reduce((bits, name) => bits | (MODIFIERS[name.trim().toLowerCase()] ?? 0), 0) : 0
        await press(action.at, action.button, action.count, modifiers)
        break
      }
      case 'drag': {
        const from = await pointOf(action.from), to = await pointOf(action.to)
        await mouse('mouseMoved', from)
        await mouse('mousePressed', { ...from, button: 'left', clickCount: 1 })
        for (let step = 1; step <= 8; step++) await mouse('mouseMoved', { x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8, button: 'left', buttons: 1 })
        await mouse('mouseReleased', { ...to, button: 'left', clickCount: 1 })
        break
      }
      case 'scroll': {
        const { cssLayoutViewport: view } = await cdp('Page.getLayoutMetrics') as { cssLayoutViewport: { clientWidth: number; clientHeight: number } }
        const across = action.direction === 'left' || action.direction === 'right'
        const by = (action.direction === 'up' || action.direction === 'left' ? -1 : 1) * action.pages * (across ? view.clientWidth : view.clientHeight)
        const at = action.at === null ? { x: view.clientWidth / 2, y: view.clientHeight / 2 } : await pointOf(action.at)
        await mouse('mouseWheel', { ...at, deltaX: across ? by : 0, deltaY: across ? 0 : by })
        break
      }
      case 'value': {
        // A list, a slider or a date takes its value; a text field is typed over, as a person does.
        const set = await onNode(action.index, `function (value) {
          if (this.disabled || this.readOnly) throw new Error('This field cannot be changed')
          if (this instanceof HTMLSelectElement) {
            const option = [...this.options].find(o => o.value === value || o.label === value || o.text.trim() === value)
            if (!option) throw new Error('No such option: ' + [...this.options].map(o => o.text.trim()).join(', '))
            this.value = option.value
          } else if (this instanceof HTMLInputElement && /^(range|color|date|time|month|week|datetime-local)$/.test(this.type)) this.value = value
          else { this.focus(); if (this.select) this.select(); else getSelection().selectAllChildren(this); return false }
          this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        }`, [action.text])
        if (set) break
        if (action.text) await cdp('Input.insertText', { text: action.text })
        else await key('Backspace')
        break
      }
      case 'select': {
        const found = await onNode(action.index, `function (text, prefix, suffix, selection) {
          const field = 'selectionStart' in this && typeof this.value === 'string'
          const whole = field ? this.value : this.textContent
          const at = whole.indexOf(prefix + text + suffix)
          if (at < 0) return false
          const start = at + prefix.length, end = start + text.length
          const from = selection === 'cursor_after' ? end : start, to = selection === 'cursor_before' ? start : end
          this.focus()
          if (field) { this.setSelectionRange(from, to); return true }
          const range = document.createRange(), walk = document.createTreeWalker(this, NodeFilter.SHOW_TEXT)
          let seen = 0, open = false
          while (walk.nextNode()) {
            const node = walk.currentNode, length = node.data.length
            if (!open && from <= seen + length) { range.setStart(node, from - seen); open = true }
            if (open && to <= seen + length) { range.setEnd(node, to - seen); break }
            seen += length
          }
          getSelection().removeAllRanges(); getSelection().addRange(range)
          return true
        }`, [action.text, action.prefix ?? '', action.suffix ?? '', action.selection])
        if (!found) throw new Error(`Element ${action.index} does not contain that text`)
        break
      }
      case 'type':
        if (action.index !== null) await focus(action.index)
        await cdp('Input.insertText', { text: action.text })
        break
      case 'key':
        if (action.index !== null) await focus(action.index)
        await key(action.key)
        break
      case 'navigate': {
        const { errorText } = await cdp('Page.navigate', { url: action.url }) as { errorText?: string }
        if (errorText) throw new Error(`The page did not open: ${errorText}`)
        break
      }
      case 'history': {
        if (action.go === 'reload') { await cdp('Page.reload'); break }
        const { entries, currentIndex } = await cdp('Page.getNavigationHistory') as { entries: { id: number }[]; currentIndex: number }
        const entry = entries[currentIndex + (action.go === 'back' ? -1 : 1)]
        if (!entry) throw new Error(`There is no page to go ${action.go} to`)
        await cdp('Page.navigateToHistoryEntry', { entryId: entry.id })
        break
      }
    }
    await settle(signal)
    return undefined
  }

  /** What an action starts (a load, a redraw) gets a moment, so the next read does not show the page before it. */
  async function settle(signal: AbortSignal) {
    const until = Date.now() + SETTLE_MS
    do {
      await new Promise(resolve => setTimeout(resolve, 120))
      signal.throwIfAborted()
    } while (!page.isDestroyed() && page.isLoadingMainFrame() && Date.now() < until)
  }

  function read(tree: AXTree, full: boolean): string {
    const before = shown
    const lines: string[] = []
    const now: typeof shown = new Map()
    let left = 0
    for (const { node, depth, line } of ariaLines(tree.nodes)) {
      const key = node.backendDOMNodeId
      if (key === undefined || now.has(key)) continue
      if (now.size >= MAX_LINES) { left++; continue }
      const old = before.get(key)
      const row = { id: old?.id ?? ++counter, line, node }
      now.set(key, row)
      const changed = !old ? '+ ' : old.line !== line ? '~ ' : null
      if (full || before.size === 0) lines.push(`${'  '.repeat(depth)}${row.id} ${line}`)
      else if (changed) lines.push(`${changed}${row.id} ${line}`)
    }
    const gone = full || before.size === 0 ? [] : [...before].filter(([key]) => !now.has(key)).map(([, row]) => row.id)
    if (gone.length) lines.push(`Removed element IDs: ${gone.join(', ')}`)
    if (left) lines.push(`… and ${left} more elements. Scroll does not shorten this list; look for what you need with getScreenshot().`)
    shown = now
    return [`${page.getTitle()} — ${page.getURL()}`, ...(lines.length ? lines : ['No changes.'])].join('\n')
  }

  /** One pixel of the picture is one unit of `click([x, y])`, whatever the screen's scale. */
  async function picture(cdp: (method: string, params?: Record<string, unknown>) => Promise<unknown>): Promise<string> {
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' }) as { data: string }
    const { cssLayoutViewport: view } = await cdp('Page.getLayoutMetrics') as { cssLayoutViewport: { clientWidth: number } }
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    if (image.isEmpty()) throw new Error('The page gave no picture')
    return image.getSize().width === view.clientWidth ? data : image.resize({ width: view.clientWidth }).toPNG().toString('base64')
  }

  return {
    act,
    async release() {
      page.removeListener('did-navigate', turned)
      try { await cleanup() } finally { protocol.close('The page was given back') }
    },
  }
}
