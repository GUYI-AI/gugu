import { z } from 'zod'
import { ariaLines, centreOf, readNodes, type AXNode } from './page-outline'
import { leasePageProtocol } from './leased-page-protocol'
import type { LeasablePage } from './page-protocol'
import { dialogWords, type PageDialogs } from './browser-page-dialogs'
import { cssPixelScreenshot } from './css-pixel-screenshot'

const index = z.number().int().positive()
const place = z.union([index, z.tuple([z.number().min(0).max(16_384), z.number().min(0).max(16_384)])])
const text = z.string().max(100_000)
/** Base64 characters. A larger picture is sent as a JPEG. */
const LARGEST_PNG = 5 * 1024 * 1024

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
  z.object({ kind: z.literal('type'), index: place.nullable(), text }).strict(),
  z.object({ kind: z.literal('key'), index: place.nullable(), key: z.string().min(1).max(60) }).strict(),
  z.object({ kind: z.literal('navigate'), url: z.string().min(1).max(16_384) }).strict(),
  z.object({ kind: z.literal('history'), go: z.enum(['back', 'forward', 'reload']) }).strict(),
  z.object({ kind: z.literal('wait'), text: z.string().min(1).max(1_000), gone: z.boolean().default(false), timeoutMs: z.number().int().min(0).max(60_000).default(10_000) }).strict(),
  z.object({ kind: z.literal('dialog'), accept: z.boolean() }).strict(),
  z.object({ kind: z.literal('logs') }).strict(),
  z.object({ kind: z.literal('evaluate'), expression: text }).strict(),
])
export type ComputerPageAction = z.output<typeof computerPageAction>

type Place = z.output<typeof place>
type Do = (action: ComputerPageAction) => Promise<unknown>
type Doing<K extends ComputerPageAction['kind']> = { [Kind in K]: (action: Extract<ComputerPageAction, { kind: Kind }>) => Promise<unknown> }
/** A document of the page. One from another site runs in a process of its own: its own session, in the box of its `owner`. */
interface Frame { session?: string; owner?: { frame: Frame; node: AXNode } }
interface Line { frame: Frame; node: AXNode; depth: number; line: string }
const MAX_LOGS = 200
export const NO_LOGS = 'Nothing new.'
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

/** The element that has a document's keyboard, through shadow roots and the same site's frames. */
const FOCUSED = `(() => { let at = document.activeElement; for (let inside; (inside = at?.shadowRoot?.activeElement ?? at?.contentDocument?.activeElement);) at = inside; return at })()`

/** What code run in the page answered, or its own reason for refusing. */
function valueOf(reply: unknown): unknown {
  const { result, exceptionDetails } = reply as { result: { value?: unknown; description?: string }; exceptionDetails?: unknown }
  if (exceptionDetails) throw new Error(result.description?.split('\n')[0]!.replace(/^Error: /, '') ?? 'The page refused that')
  return result.value
}

/** `work`, waited for no longer than `signal`. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
    if (signal.aborted) stop()
  })
}

/**
 * One borrowed page, worked by fixed commands. The page protocol stays in here: a script gets numbers, text and
 * pictures, never the debugger, and cannot name a command of its own. `allows` is what the page may show while it is held.
 */
export function computerPageView(page: LeasablePage, options: {
  ready: Promise<void>; capture(params: Record<string, unknown>): Promise<unknown>; allows?(url: string): boolean
  /** A phone's page: a click is a finger's tap. */
  touch?: boolean
  /** Who holds the dialogs of a page a person may be looking at (browser-page-dialogs.ts). Without it, the page protocol does. */
  dialogs?: Pick<PageDialogs, 'waiting' | 'answer'>
  /**
   * Where keys and text go when the page protocol's `Input` does not keep them in the page: an App's <webview>, whose
   * lender gives its own WebContents (native-page-input.ts). Without it, the page protocol gives them.
   */
  nativeKeys?(method: string, params: Record<string, unknown>): Promise<void>
}) {
  const { protocol, cleanup } = leasePageProtocol(page, options)
  let counter = 0
  let shown = new Map<string, Line & { id: number }>()
  const turned = () => { shown = new Map() }
  page.on('did-navigate', turned)
  let logs: string[] = []
  const logged = (event: { level: string; message: string; lineNumber: number; sourceId: string }) => {
    logs = [...logs, `${event.level}: ${event.message}${event.sourceId ? ` (${event.sourceId}:${event.lineNumber})` : ''}`].slice(-MAX_LOGS)
  }
  page.on('console-message', logged)

  /** The sessions of the documents from other sites, by frame. */
  const apart = new Map<string, string>()
  /** The dialog the page waits on, which can be older than this loan: nothing else of the page answers until it is answered. */
  let told: string | undefined
  const waiting = () => options.dialogs ? options.dialogs.waiting() : told
  let interrupt: ((error: Error) => void) | undefined
  const asks = (dialog: string) => new Error(`The page now waits on a dialog, ${dialog}. Answer it with answerDialog(true) or answerDialog(false).`)
  let prepared: Promise<unknown> | undefined
  /** Sent at once and in this order, for as long as the page is held: no action's own end takes it away from the next. */
  const prepare = () => {
    const reach = (session?: string) => protocol.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session)
    protocol.onMessage((method, params) => {
      if (method === 'Target.attachedToTarget') {
        const session = params.sessionId as string
        apart.set((params.targetInfo as { targetId: string }).targetId, session)
        void reach(session).catch(() => { /* It went away again. */ })
      } else if (method === 'Target.detachedFromTarget') {
        for (const [frame, session] of apart) if (session === params.sessionId) apart.delete(frame)
      } else if (method === 'Page.javascriptDialogClosed') told = undefined
      // A prompt is cancelled by the browser itself.
      else if (method === 'Page.javascriptDialogOpening' && params.type !== 'prompt') {
        told = dialogWords(String(params.type), String(params.message))
        interrupt?.(asks(told))
      }
    })
    return Promise.all([protocol.send('Page.enable'), reach(),
      ...(options.touch ? [protocol.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })] : [])])
  }

  async function act(action: ComputerPageAction, signal: AbortSignal): Promise<unknown> {
    if (!prepared) { prepared = prepare(); prepared.catch(() => { /* Told to each action that waits for it. */ }) }
    // While an address does not answer, Chrome does not answer Page.enable either. A goto is what leaves such an address,
    // so it goes out behind the preparation without waiting for its answers, and waits for them before it says it opened.
    // Nor does it while the page waits on a dialog.
    if (action.kind !== 'navigate' && !waiting()) await until(prepared, signal)
    if (action.kind === 'logs') { const said = logs; logs = []; return said.join('\n') || NO_LOGS }
    if (action.kind === 'dialog') {
      if (!waiting()) throw new Error('The page shows no dialog')
      // A call stopped by now answers nothing, and the page still waits.
      signal.throwIfAborted()
      if (options.dialogs) options.dialogs.answer(action.accept)
      else await protocol.send('Page.handleJavaScriptDialog', { accept: action.accept }, undefined, signal)
      await settle(signal)
    }
    const dialog = waiting()
    if (dialog) throw asks(dialog)
    if (action.kind === 'dialog') return undefined
    const work = perform(action, signal)
    work.catch(() => { /* Told through the race, or cut short by a dialog. */ })
    try { return await Promise.race([work, new Promise<never>((_, reject) => { interrupt = reject })]) } finally {
      interrupt = undefined
      // The browser holds a dialog later in the turn that told of it: a call that ended before would let the next one miss it.
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  async function perform(action: ComputerPageAction, signal: AbortSignal): Promise<unknown> {
    const within = (frame: Frame) => (method: string, params: Record<string, unknown> = {}) => protocol.send(method, params, frame.session, signal)
    const cdp = within({})
    const lineOf = (id: number) => {
      const found = [...shown.values()].find(row => row.id === id)
      if (!found) throw new Error(`No element ${id} on the page as you last read it. Read getAXState() again.`)
      return found
    }
    const pointOf = async (at: Place) => {
      if (typeof at !== 'number') return { x: at[0], y: at[1] }
      const { frame, node } = lineOf(at)
      let { x, y } = await centreOf(within(frame), node)
      for (let owner = frame.owner; owner; owner = owner.frame.owner) {
        const { model } = await within(owner.frame)('DOM.getBoxModel', { backendNodeId: owner.node.backendDOMNodeId }) as { model: { content: number[] } }
        x += model.content[0]!
        y += model.content[1]!
      }
      return { x, y }
    }
    /** The page's outline, with each frame's own under the frame. */
    const outline = async (frame: Frame = {}, frameId?: string, deeper = 0): Promise<Line[]> => {
      const lines: Line[] = []
      for (const { node, depth, line } of ariaLines(await readNodes(within(frame), frameId))) {
        lines.push({ frame, node, line, depth: depth + deeper })
        if (node.role?.value !== 'Iframe') continue
        const { node: element } = await within(frame)('DOM.describeNode', { backendNodeId: node.backendDOMNodeId }) as { node: { frameId?: string } }
        const session = element.frameId && apart.get(element.frameId)
        // A frame can go, or still be coming, while the page is read.
        if (element.frameId) lines.push(...await outline(session ? { session, owner: { frame, node } } : frame, session ? undefined : element.frameId, depth + deeper + 1).catch(() => []))
      }
      signal.throwIfAborted()
      return lines
    }
    const mouse = (type: string, params: Record<string, unknown>) => cdp('Input.dispatchMouseEvent', { type, ...params })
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
    const focus = (id: number) => { const { frame, node } = lineOf(id); return within(frame)('DOM.focus', { backendNodeId: node.backendDOMNodeId }) }
    /** The session of the other site's frame that holds the cursor, however deep; `session` itself where none does. */
    const holding = async (session?: string): Promise<string | undefined> => {
      const { result } = await within({ session })('Runtime.evaluate', { expression: FOCUSED }) as { result: { objectId?: string } }
      if (!result.objectId) return session
      const { node } = await within({ session })('DOM.describeNode', { objectId: result.objectId }) as { node: { frameId?: string } }
      const inner = node.frameId && apart.get(node.frameId)
      return inner ? holding(inner) : session
    }
    /**
     * @@@keys-stay-in-page - Where an action's keys and text go: the element of `id`, else the cursor. `nativeKeys` does
     * not reach another site's frame, which that frame's own session does.
     */
    const keyboard = async (id?: number) => {
      const { nativeKeys } = options
      if (!nativeKeys) return cdp
      const session = (id === undefined ? undefined : lineOf(id).frame.session) ?? await holding()
      if (session) return within({ session })
      return (method: string, params: Record<string, unknown>) => {
        signal.throwIfAborted()
        return nativeKeys(method, params)
      }
    }
    const onNode = async (id: number, functionDeclaration: string, args: unknown[] = []) => {
      const { frame, node } = lineOf(id)
      const { object } = await within(frame)('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId }) as { object: { objectId: string } }
      return valueOf(await within(frame)('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration, arguments: args.map(value => ({ value })), returnByValue: true }))
    }
    const key = async (send: Awaited<ReturnType<typeof keyboard>>, said: string) => {
      const { text: typed, ...event } = chord(said)
      await send('Input.dispatchKeyEvent', { ...event, type: typed ? 'keyDown' : 'rawKeyDown', ...(typed ? { text: typed } : {}) })
      await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
    }
    const reading: Doing<'ax' | 'picture' | 'evaluate' | 'wait'> = {
      ax: async action => read(await outline(), action.full),
      picture: async () => picture(cdp),
      evaluate: async action => valueOf(await cdp('Runtime.evaluate', { expression: action.expression, throwOnSideEffect: true, returnByValue: true, timeout: 5_000 })),
      wait: async action => {
        const wanted = action.text.toLowerCase()
        for (const until = Date.now() + action.timeoutMs; (await outline()).some(({ line }) => line.toLowerCase().includes(wanted)) === action.gone;) {
          if (Date.now() >= until) throw new Error(`${JSON.stringify(action.text)} is ${action.gone ? 'still' : 'not'} on the page after ${action.timeoutMs} ms`)
          await new Promise(resolve => setTimeout(resolve, 250))
          signal.throwIfAborted()
        }
      },
    }
    const acting: Doing<'click' | 'drag' | 'scroll' | 'value' | 'select' | 'type' | 'key' | 'navigate' | 'history'> = {
      click: async action => {
        const modifiers = action.keys ? action.keys.split('+').reduce((bits, name) => bits | (MODIFIERS[name.trim().toLowerCase()] ?? 0), 0) : 0
        await press(action.at, action.button, action.count, modifiers)
      },
      drag: async action => {
        const from = await pointOf(action.from), to = await pointOf(action.to)
        await mouse('mouseMoved', from)
        await mouse('mousePressed', { ...from, button: 'left', clickCount: 1 })
        for (let step = 1; step <= 8; step++) await mouse('mouseMoved', { x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8, button: 'left', buttons: 1 })
        await mouse('mouseReleased', { ...to, button: 'left', clickCount: 1 })
      },
      scroll: async action => {
        const { cssLayoutViewport: view } = await cdp('Page.getLayoutMetrics') as { cssLayoutViewport: { clientWidth: number; clientHeight: number } }
        const across = action.direction === 'left' || action.direction === 'right'
        const by = (action.direction === 'up' || action.direction === 'left' ? -1 : 1) * action.pages * (across ? view.clientWidth : view.clientHeight)
        const at = action.at === null ? { x: view.clientWidth / 2, y: view.clientHeight / 2 } : await pointOf(action.at)
        await mouse('mouseWheel', { ...at, deltaX: across ? by : 0, deltaY: across ? 0 : by })
      },
      value: async action => {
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
        if (set) return
        const send = await keyboard(action.index)
        if (action.text) await send('Input.insertText', { text: action.text })
        else await key(send, 'Backspace')
      },
      select: async action => {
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
      },
      type: async action => {
        if (action.index !== null) await into(action.index)
        const send = await keyboard(typeof action.index === 'number' ? action.index : undefined)
        await send('Input.insertText', { text: action.text })
      },
      key: async action => {
        if (action.index !== null) await into(action.index)
        await key(await keyboard(typeof action.index === 'number' ? action.index : undefined), action.key)
      },
      navigate: async action => {
        const { errorText } = await cdp('Page.navigate', { url: action.url }) as { errorText?: string }
        if (errorText) throw new Error(`The page did not open: ${errorText}`)
        await until(prepared!, signal)
      },
      history: async action => {
        if (action.go === 'reload') { await cdp('Page.reload'); return }
        const { entries, currentIndex } = await cdp('Page.getNavigationHistory') as { entries: { id: number }[]; currentIndex: number }
        const entry = entries[currentIndex + (action.go === 'back' ? -1 : 1)]
        if (!entry) throw new Error(`There is no page to go ${action.go} to`)
        await cdp('Page.navigateToHistoryEntry', { entryId: entry.id })
      },
    }
    /** Where typed text goes: the element of that number, or what a click at that point leaves focused. */
    const into = (at: Place) => typeof at === 'number' ? focus(at) : acting.click({ kind: 'click', at, button: 'left', count: 1 })
    if (action.kind in reading) return (reading[action.kind as keyof typeof reading] as Do)(action)
    await (acting[action.kind as keyof typeof acting] as Do)(action)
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

  function read(outline: Line[], full: boolean): string {
    const before = shown
    const lines: string[] = []
    const now: typeof shown = new Map()
    let left = 0
    for (const { frame, node, depth, line } of outline) {
      const key = `${frame.session ?? ''}:${node.backendDOMNodeId}`
      if (node.backendDOMNodeId === undefined || now.has(key)) continue
      if (now.size >= MAX_LINES) { left++; continue }
      const old = before.get(key)
      const row = { id: old?.id ?? ++counter, line, node, depth, frame }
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

  /** One pixel of the picture is one unit of `click([x, y])`, whatever the screen's scale (@@@css-pixel-picture). */
  async function picture(cdp: (method: string, params?: Record<string, unknown>) => Promise<unknown>): Promise<string> {
    const png = (await cssPixelScreenshot(cdp, { format: 'png' })).data
    // A large view full of photos makes a PNG no link to an account's process takes; the JPEG has the same pixels.
    return png.length <= LARGEST_PNG ? png : (await cssPixelScreenshot(cdp, { format: 'jpeg', quality: 80 })).data
  }

  return {
    act,
    async release() {
      page.removeListener('did-navigate', turned)
      page.removeListener('console-message', logged)
      try { await cleanup() } finally { protocol.close('The page was given back') }
    },
  }
}
