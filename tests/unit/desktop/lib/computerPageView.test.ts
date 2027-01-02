import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const { send, heard, cleanup } = vi.hoisted(() => ({ cleanup: vi.fn(async () => {}), send: vi.fn(), heard: { tell: (_method: string, _params: object) => {} } }))
vi.mock('electron', () => ({ nativeImage: {} }))
vi.mock('@main/core/browser/leased-page-protocol', () => ({ leasePageProtocol: () => ({ protocol: { send, close: vi.fn(), onMessage: (listener: typeof heard.tell) => { heard.tell = listener } }, cleanup }) }))

import { injectInput } from '../../../../apps/desktop/electron/foundation/person-input'
import { computerPageView } from '@main/core/browser/computer-page-view'

const signal = new AbortController().signal
const node = (id: number, role: string, name: string, parent?: number, children: number[] = []) => ({
  nodeId: String(id), parentId: parent && String(parent), childIds: children.map(String), ignored: false, role: { value: role }, name: { value: name }, backendDOMNodeId: id,
})
function open(answers: Record<string, (params: Record<string, never>, session?: string, signal?: AbortSignal) => unknown>, touch = false, dialogs?: Parameters<typeof computerPageView>[1]['dialogs']) {
  send.mockReset()
  send.mockImplementation(async (method: string, params: Record<string, never>, session?: string, signal?: AbortSignal) => answers[method]?.(params, session, signal) ?? {})
  const page = Object.assign(new EventEmitter(), { getTitle: () => 'Tea', getURL: () => 'https://tea.example/', isDestroyed: () => false, isLoadingMainFrame: () => false })
  return { page, ...computerPageView(page as never, { ready: Promise.resolve(), capture: async () => ({}), touch, dialogs }) }
}
const sent = (method: string) => send.mock.calls.filter(([name]) => name === method)

describe('working a page', () => {
  it('stops an undispatched Enter on a local press, even after undo, blur and another read', async () => {
    const ready = Promise.withResolvers<void>()
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000006400000064', 'hex').toString('base64')
    const view = open({
      'Page.enable': () => ready.promise,
      'Accessibility.getFullAXTree': () => ({ nodes: [node(1, 'RootWebArea', 'Tea')] }),
      'Page.getLayoutMetrics': () => ({ cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 100, clientHeight: 100 }, cssContentSize: { x: 0, y: 0, width: 100, height: 100 } }),
      'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
      'Page.createIsolatedWorld': () => ({ executionContextId: 1 }),
      'Runtime.evaluate': () => ({ result: { value: [100, 100] } }),
      'Page.captureScreenshot': () => ({ data: png }),
    })
    const enter = { kind: 'key', index: null, key: 'Enter' } as const
    const pending = view.act(enter, signal)
    view.page.emit('before-input-event', {}, { type: 'keyDown', key: 'q' })
    view.page.emit('before-input-event', {}, { type: 'keyDown', key: 'z', control: true })
    view.page.emit('blur')
    ready.resolve()
    await expect(pending).rejects.toThrow('person took over')
    await expect(view.act({ kind: 'ax', full: true }, signal)).rejects.toThrow('person took over')
    await expect(view.act(enter, signal)).rejects.toThrow('person took over')
    expect(sent('Input.dispatchKeyEvent')).toHaveLength(0)
    await view.release()
    expect(view.page.listenerCount('before-input-event')).toBe(1)
    expect(() => view.assertControl()).toThrow('person took over')
    for (const read of [{ kind: 'picture' }, { kind: 'ax', full: true }] as const) {
      const fresh = computerPageView(view.page as never, { ready: Promise.resolve(), capture: async () => ({}) })
      await expect(fresh.act(enter, signal)).rejects.toThrow()
      expect(await fresh.act(read, signal)).toContain(read.kind === 'picture' ? png : 'Tea')
      await expect(fresh.act(enter, signal)).rejects.toThrow('person took over')
      expect(() => fresh.assertControl()).toThrow('person took over')
      await fresh.release()
    }
    expect(sent('Input.dispatchKeyEvent')).toHaveLength(0)
  })

  it.each([['before-input-event', 'keyDown'], ['before-mouse-event', 'mouseDown']])('keeps a %s between leases on that page', async (event, type) => {
    const first = open({})
    const borrow = () => computerPageView(first.page as never, { ready: Promise.resolve(), capture: async () => ({}) })
    await first.release()
    for (let i = 0; i < 3; i++) {
      const idle = borrow()
      expect(() => idle.assertControl()).not.toThrow()
      await idle.release()
    }
    first.page.emit(event, {}, { type })
    first.page.emit('blur')
    const next = borrow()
    await expect(next.act({ kind: 'key', index: null, key: 'Enter' }, signal)).rejects.toThrow('person took over')
    expect(() => next.assertControl()).toThrow('person took over')
    expect(sent('Input.dispatchKeyEvent')).toHaveLength(0)
    await next.release()
    expect(first.page.listenerCount(event)).toBe(1)
    first.page.emit('destroyed')
    expect(first.page.listenerCount('before-input-event')).toBe(0)
    expect(first.page.listenerCount('before-mouse-event')).toBe(0)
  })

  it('does not mistake injected events or a passing cursor for a takeover', async () => {
    const view = open({})
    injectInput(() => view.page.emit('before-input-event', {}, { type: 'keyDown' }))
    view.page.emit('before-mouse-event', {}, { type: 'mouseMove' })
    await view.act({ kind: 'type', index: null, text: 'once' }, signal)
    view.page.emit('before-mouse-event', {}, { type: 'mouseDown' })
    await expect(view.act({ kind: 'type', index: null, text: 'twice' }, signal)).rejects.toThrow('person took over')
    expect(sent('Input.insertText')).toHaveLength(1)
    await view.release()
  })

  it('sends a picture too large as a PNG as a JPEG of the same pixels', async () => {
    const probe = Buffer.from('89504e470d0a1a0a0000000d494844520000006400000064', 'hex').toString('base64')
    let png = 'A'.repeat(5 * 1024 * 1024)
    const view = open({
      'Page.getLayoutMetrics': () => ({ cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 }, cssContentSize: { x: 0, y: 0, width: 800, height: 600 } }),
      'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
      'Page.createIsolatedWorld': () => ({ executionContextId: 1 }),
      'Runtime.evaluate': () => ({ result: { value: [800, 600] } }),
      'Page.captureScreenshot': (params) => {
        const { format, clip } = params as unknown as { format: string; clip: { width: number } }
        return { data: format === 'jpeg' ? '/9j/smaller' : clip.width === 100 ? probe : png }
      },
    })
    expect(await view.act({ kind: 'picture' }, signal)).toBe(png)
    png += 'A'
    expect(await view.act({ kind: 'picture' }, signal)).toBe('/9j/smaller')
    expect(sent('Page.captureScreenshot').at(-1)![1]).toMatchObject({ format: 'jpeg', clip: { width: 800, height: 600 } })
  })

  it('says why a field did not take a value, and types nothing anywhere else', async () => {
    const view = open({
      'Accessibility.getFullAXTree': () => ({ nodes: [node(1, 'RootWebArea', '', undefined, [2]), node(2, 'combobox', 'Tea', 1)] }),
      'DOM.resolveNode': () => ({ object: { objectId: 'tea' } }),
      'Runtime.callFunctionOn': () => ({ result: { description: 'Error: No such option: Green, Oolong\n    at HTMLSelectElement.<anonymous>' }, exceptionDetails: { text: 'Uncaught' } }),
    })
    expect(await view.act({ kind: 'ax', full: true }, signal)).toContain('1 combobox "Tea"')
    await expect(view.act({ kind: 'value', index: 1, text: 'Black' }, signal)).rejects.toThrow(/^No such option: Green, Oolong$/)
    expect(sent('Input.insertText')).toEqual([])
  })

  const typed = async (view: ReturnType<typeof open>) => {
    await view.act({ kind: 'type', index: null, text: 'hello' }, signal)
    await view.act({ kind: 'key', index: null, key: 'ArrowUp' }, signal)
    await view.act({ kind: 'key', index: null, key: 'Enter' }, signal)
  }

  it('gives a page its text and keys by the page protocol and leaves the keyboard where it is', async () => {
    await typed(open({}))
    expect([sent('Input.insertText').length, sent('Input.dispatchKeyEvent').length]).toEqual([1, 4])
  })

  it('reads a frame from another site under its place, and clicks in it where it is on the page', async () => {
    const box = (x: number, y: number) => ({ model: { content: [x, y, x + 100, y, x + 100, y + 20, x, y + 20], border: [x, y, x + 100, y, x + 100, y + 20, x, y + 20] } })
    const view = open({
      'Target.setAutoAttach': (_params, session) => { if (!session) heard.tell('Target.attachedToTarget', { sessionId: 'pay', targetInfo: { targetId: 'pay-frame', type: 'iframe' } }) },
      // The two documents number their elements apart, so the numbers meet.
      'Accessibility.getFullAXTree': (_params, session) => ({ nodes: session
        ? [node(1, 'RootWebArea', '', undefined, [2]), node(2, 'button', 'Pay', 1)]
        : [node(1, 'RootWebArea', '', undefined, [2]), node(2, 'Iframe', 'Payment', 1)] }),
      'DOM.describeNode': () => ({ node: { frameId: 'pay-frame' } }),
      'DOM.getBoxModel': (_params, session) => session ? box(10, 5) : box(200, 300),
    })
    expect(await view.act({ kind: 'ax', full: true }, signal)).toContain('1 Iframe "Payment"\n  2 button "Pay"')
    await view.act({ kind: 'click', at: 2, button: 'left', count: 1 }, signal)
    expect(sent('Input.dispatchMouseEvent').map(([, params, session]) => [params.type, params.x, params.y, session]))
      .toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'].map(type => [type, 260, 315, undefined]))
  })

  it('tells of a dialog the click brought up instead of waiting on it, and goes on once it is answered', async () => {
    const view = open({
      'Input.dispatchMouseEvent': params => params['type'] === 'mouseReleased' ? new Promise(() => heard.tell('Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?' })) : {},
      'Page.handleJavaScriptDialog': () => heard.tell('Page.javascriptDialogClosed', { result: false }),
    })
    await expect(view.act({ kind: 'click', at: [5, 5], button: 'left', count: 1 }, signal)).rejects.toThrow('confirm "Sure?"')
    await expect(view.act({ kind: 'picture' }, signal)).rejects.toThrow('answerDialog')
    await view.act({ kind: 'dialog', accept: false }, signal)
    expect(sent('Page.handleJavaScriptDialog')[0]![1]).toEqual({ accept: false })
    await expect(view.act({ kind: 'dialog', accept: true }, signal)).rejects.toThrow('shows no dialog')
  })

  it('answers nothing for a call that was stopped, and the next call can still answer', async () => {
    let reach = () => {}
    const connected = new Promise<void>(resolve => { reach = resolve }), answered: unknown[] = []
    const view = open({
      'Input.dispatchMouseEvent': params => params['type'] === 'mouseReleased' ? new Promise(() => heard.tell('Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete?' })) : {},
      // As the page protocol does: it reaches the page first, and sends nothing for a call stopped meanwhile.
      'Page.handleJavaScriptDialog': async (params, _session, call) => {
        await connected
        call?.throwIfAborted()
        answered.push(params)
        heard.tell('Page.javascriptDialogClosed', { result: true })
      },
    })
    await expect(view.act({ kind: 'click', at: [5, 5], button: 'left', count: 1 }, signal)).rejects.toThrow('confirm "Delete?"')
    const stopped = new AbortController(), call = view.act({ kind: 'dialog', accept: true }, stopped.signal)
    stopped.abort(new Error('stopped'))
    reach()
    await expect(call).rejects.toThrow('stopped')
    expect(answered).toEqual([])
    await expect(view.act({ kind: 'picture' }, signal)).rejects.toThrow('confirm "Delete?"')
    await view.act({ kind: 'dialog', accept: false }, signal)
    expect(answered).toEqual([{ accept: false }])
  })

  it('answers nothing where the dialog is kept either, for a call that was stopped', async () => {
    const held = { waiting: () => 'confirm "Delete?"', answer: vi.fn() }
    await expect(open({}, false, held).act({ kind: 'dialog', accept: true }, AbortSignal.abort(new Error('stopped')))).rejects.toThrow('stopped')
    expect(held.answer).not.toHaveBeenCalled()
  })

  it('answers "leave this page?" where it is kept when the browser did not wait for an answer', async () => {
    const asks = (result: boolean) => {
      heard.tell('Page.javascriptDialogOpening', { type: 'beforeunload', message: '' })
      heard.tell('Page.javascriptDialogClosed', { result })
    }
    // Leaving is the step done again: the page asks a second time, and is let go.
    const held = { open: true, waiting: () => held.open ? 'beforeunload ""' : undefined, answer: vi.fn(() => { held.open = false; setTimeout(() => asks(true)) }) }
    const view = open({ 'Page.navigate': () => new Promise(() => setTimeout(() => asks(false))) }, false, held)
    await expect(view.act({ kind: 'navigate', url: 'https://tea.example/' }, signal)).rejects.toThrow('beforeunload')
    await view.act({ kind: 'dialog', accept: true }, signal)
    expect(held.answer).toHaveBeenCalledWith(true)
    expect(sent('Page.handleJavaScriptDialog')).toEqual([])
    await expect(view.act({ kind: 'dialog', accept: true }, signal)).rejects.toThrow('shows no dialog')
  })

  /** A dialog that opened before the page was lent: the page answers `Page.enable` once somebody has answered the dialog. */
  const waitsOn = (words: string) => {
    let resume = () => {}
    const held = { open: words as string | undefined, waiting: () => held.open, answer: vi.fn(() => { held.open = undefined; resume() }) }
    const view = open({ 'Page.enable': () => new Promise(resolve => { resume = () => resolve({}) }), 'Accessibility.getFullAXTree': () => ({ nodes: [node(1, 'RootWebArea', '', undefined, [2]), node(2, 'button', 'Pour', 1)] }) }, false, held)
    return { held, view, soon: AbortSignal.timeout(1_000) }
  }

  it.each(['alert "Saved"', 'confirm "Sure?"', 'beforeunload ""'])('tells a later call of the dialog the page still waits on (%s), answers it, and goes on', async words => {
    const { held, view, soon } = waitsOn(words)
    await expect(view.act({ kind: 'ax', full: true }, soon)).rejects.toThrow(`waits on a dialog, ${words}. Answer it with answerDialog`)
    expect(held.answer).not.toHaveBeenCalled()
    await view.act({ kind: 'dialog', accept: true }, soon)
    expect(held.answer).toHaveBeenCalledWith(true)
    expect(await view.act({ kind: 'ax', full: true }, soon)).toContain('button "Pour"')
  })

  it('ends a call the dialog cut short only once the dialog is held', async () => {
    const held = { open: undefined as string | undefined, waiting: () => held.open, answer: vi.fn() }
    const view = open({ 'Input.dispatchMouseEvent': params => params['type'] === 'mouseReleased' ? new Promise(() => setTimeout(() => {
      heard.tell('Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?' })
      // The browser's own turn goes on after what it told has been heard.
      void (async () => { for (let i = 0; i < 50; i++) await null; held.open = 'confirm "Sure?"' })()
    })) : {} }, false, held)
    await expect(view.act({ kind: 'click', at: [5, 5], button: 'left', count: 1 }, signal)).rejects.toThrow('confirm "Sure?"')
    expect(held.waiting()).toBe('confirm "Sure?"')
  })

  it('goes on when the person answered the dialog first', async () => {
    const { held, view, soon } = waitsOn('confirm "Sure?"')
    await expect(view.act({ kind: 'ax', full: true }, soon)).rejects.toThrow('answerDialog')
    held.answer()
    expect(await view.act({ kind: 'ax', full: true }, soon)).toContain('button "Pour"')
    await expect(view.act({ kind: 'dialog', accept: true }, soon)).rejects.toThrow('shows no dialog')
  })

  it('tells of the next dialog when the answer brings up another', async () => {
    const { held, view, soon } = waitsOn('confirm "Delete?"')
    held.answer.mockImplementationOnce(() => { held.open = 'alert "Deleted"' })
    await expect(view.act({ kind: 'dialog', accept: true }, soon)).rejects.toThrow('alert "Deleted"')
    await view.act({ kind: 'dialog', accept: true }, soon)
    expect(await view.act({ kind: 'ax', full: true }, soon)).toContain('button "Pour"')
  })

  /** A page at an address that does not answer: Chrome answers `Page.enable` once the page is somewhere else. */
  const loading = () => {
    let answer = () => {}
    return { answer: () => answer(), 'Page.enable': (_params: object, _session?: string, signal?: AbortSignal) => new Promise((resolve, reject) => {
      answer = () => resolve({})
      signal?.addEventListener('abort', () => reject(signal.reason))
    }) }
  }

  it('leaves an address that does not answer, with the page prepared before it opens the next one', async () => {
    const { answer, ...answers } = loading()
    const view = open({ ...answers, 'Page.navigate': answer }, true)
    await view.act({ kind: 'navigate', url: 'https://tea.example/' }, signal)
    expect(send.mock.calls.map(([method]) => method)).toEqual(['Page.enable', 'Target.setAutoAttach', 'Emulation.setTouchEmulationEnabled', 'Page.navigate'])
  })

  it('does not say a page opened that answers nothing, and reads it once it does', async () => {
    const { answer, ...answers } = loading()
    const view = open({ ...answers, 'Accessibility.getFullAXTree': () => ({ nodes: [node(1, 'RootWebArea', '', undefined, [2]), node(2, 'button', 'Pour', 1)] }) })
    const first = new AbortController()
    const goto = view.act({ kind: 'navigate', url: 'https://tea.example/' }, first.signal)
    setTimeout(() => first.abort(new Error('too late')), 400)
    await expect(goto).rejects.toThrow('too late')
    const read = view.act({ kind: 'ax', full: true }, signal)
    answer()
    expect(await read).toContain('button "Pour"')
  })

  it('stops waiting for a page that does not get ready when the action is stopped', async () => {
    const { answer: _answer, ...answers } = loading()
    const view = open(answers), stopped = new AbortController()
    const read = view.act({ kind: 'ax', full: true }, stopped.signal)
    stopped.abort(new Error('stopped'))
    await expect(read).rejects.toThrow('stopped')
  })

  it('tells of the question a page asks before it is left', async () => {
    const view = open({ 'Page.navigate': () => new Promise(() => setTimeout(() => heard.tell('Page.javascriptDialogOpening', { type: 'beforeunload', message: '' }))) })
    await expect(view.act({ kind: 'navigate', url: 'https://tea.example/' }, signal)).rejects.toThrow('beforeunload')
    await expect(view.act({ kind: 'navigate', url: 'https://tea.example/' }, signal)).rejects.toThrow('answerDialog')
  })
})
