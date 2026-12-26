import type { ChildProcess } from 'node:child_process'
import { spawn } from '@gugu/core/local/childProcess'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { anySignal } from '@gugu/core/shared/anySignal'

/**
 * @@@computer-repl - The agent's script runs in a process of its own: an empty environment, no inherited handles, and one
 * line to the host, on which the host reads only `cua` commands and checks each before doing it. The process is not a
 * sandbox (the agent has a terminal already); what it can never hold is the host's authority.
 *
 * `worker` is sent to that process as source, so it may use nothing from this module.
 */
function worker(load: (id: string) => unknown) {
  type Reply = { type: 'reply'; id: number; value?: unknown; error?: string }
  type Place = number | [number, number]
  const { Session } = load('node:inspector') as typeof import('node:inspector')
  const { inspect, format } = load('node:util') as typeof import('node:util')
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  const send = process.send!.bind(process)
  let sequence = 0
  let running: { id: string; output: unknown[] } | undefined
  const ask = (command: object) => {
    if (!running) return Promise.reject(new Error('No js call is running'))
    const id = ++sequence
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      send({ type: 'command', run: running!.id, id, command })
    })
  }
  const write = (value: unknown) => { running?.output.push({ text: typeof value === 'string' ? value : inspect(value, { depth: 6, maxArrayLength: 500, maxStringLength: 100_000 }) }) }
  /** The script holds only the picture. What the App says about it goes to the agent, once a call however many it takes. */
  const picture = async (handle: unknown) => {
    const taken = await ask({ kind: 'act', handle, action: { kind: 'picture' } }) as string | { image: string; words: string }
    if (typeof taken === 'string') return Buffer.from(taken, 'base64')
    if (!running?.output.some(part => (part as { text?: string }).text === taken.words)) write(taken.words)
    return Buffer.from(taken.image, 'base64')
  }
  const emitImage = (image: Uint8Array) => { running?.output.push({ image: Buffer.from(image).toString('base64') }) }
  const target = (opened: unknown) => {
    const { handle, ...facts } = opened as { handle: string; kind: string; title: string }
    const act = (action: object) => ask({ kind: 'act', handle, action })
    // Where to type: a number, [x, y], or null for the cursor; the text alone also goes to the cursor. The host checks it all before anything is sent.
    const atCursor = (at: Place | null | string | undefined, said: string | undefined, send: (index: unknown, said: unknown) => Promise<unknown>) =>
      typeof at === 'string' && said === undefined ? send(null, at) : send(at ?? null, said)
    return Object.freeze({
      ...facts,
      getAXState: (options: { disableDiffing?: boolean } = {}) => act({ kind: 'ax', full: options.disableDiffing === true }),
      getScreenshot: () => picture(handle),
      getAXStateAndScreenshot: async (options: { disableDiffing?: boolean } = {}) =>
        ({ axState: await act({ kind: 'ax', full: options.disableDiffing === true }), screenshot: await picture(handle) }),
      click: (at: Place, options: { mouseButton?: string; clickCount?: number; key?: string } = {}) =>
        act({ kind: 'click', at, button: options.mouseButton, count: options.clickCount, keys: options.key }),
      drag: (from: Place, to: Place) => act({ kind: 'drag', from, to }),
      scroll: (at: Place | null, direction: string, pages?: number) => act({ kind: 'scroll', at, direction, pages }),
      setValue: (index: number, text: string) => act({ kind: 'value', index, text }),
      selectText: (index: number, text: string, options: { prefix?: string; suffix?: string; selectionType?: string } = {}) =>
        act({ kind: 'select', index, text, prefix: options.prefix, suffix: options.suffix, selection: options.selectionType }),
      typeText: (at: Place | null | string, text?: string) => atCursor(at, text, (index, text) => act({ kind: 'type', index, text })),
      paste: (at: Place | null | string, text?: string) => atCursor(at, text, (index, text) => act({ kind: 'type', index, text })),
      pressKey: (at: Place | null | string, key?: string) => atCursor(at, key, (index, key) => act({ kind: 'key', index, key })),
      goto: (url: string) => act({ kind: 'navigate', url }),
      back: () => act({ kind: 'history', go: 'back' }),
      forward: () => act({ kind: 'history', go: 'forward' }),
      reload: () => act({ kind: 'history', go: 'reload' }),
      waitForText: (text: string, options: { gone?: boolean; timeoutMs?: number } = {}) => act({ kind: 'wait', text, gone: options.gone, timeoutMs: options.timeoutMs }),
      answerDialog: (accept: boolean) => act({ kind: 'dialog', accept }),
      getLogs: () => act({ kind: 'logs' }),
      evaluate: (code: string | ((value: unknown) => unknown), value?: unknown) =>
        act({ kind: 'evaluate', expression: typeof code === 'string' ? code : `(${code.toString()})(${JSON.stringify(value) ?? ''})` }),
      close: () => ask({ kind: 'close', handle }),
      release: () => ask({ kind: 'release', handle }),
    })
  }
  const log = (...said: unknown[]) => write(format(...said))
  Object.assign(console, { log, info: log, warn: log, error: log, debug: log })
  Object.assign(globalThis, {
    cua: Object.freeze({
      getState: () => ask({ kind: 'state' }),
      getTab: async (link: string) => target(await ask({ kind: 'tab', link })),
      getApp: async (name: string | { windowId: number }) =>
        target(await ask({ kind: 'app', app: typeof name === 'string' ? { name } : name })),
      createBrowserTab: async (_browser: string, url: string) => target(await ask({ kind: 'open', url })),
    }),
    nodeRepl: Object.freeze({ write, emitImage }),
  })
  const session = new Session()
  session.connect()
  type Evaluated = { result: { type: string; value?: unknown; objectId?: string }; exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } } }
  const post = (method: string, params: object) => new Promise<Evaluated>((resolve, reject) =>
    session.post(method, params, (error: Error | null, result?: object) => error ? reject(error) : resolve(result as Evaluated)))
  Object.defineProperty(globalThis, '__write', { value: write })
  // replMode keeps let/const between calls, lets them be declared again, and allows await at the top.
  const evaluate = async (code: string): Promise<string | undefined> => {
    const { result, exceptionDetails: thrown } = await post('Runtime.evaluate', { expression: code, replMode: true, awaitPromise: true })
    if (thrown) {
      const said = thrown.exception?.description ?? `${thrown.text} ${String(thrown.exception?.value ?? '')}`
      // Agents often write `return`, and the bare message does not say what to write instead. It is refused at parsing.
      if (said.startsWith('SyntaxError: Illegal return statement')) return `SyntaxError: Illegal return statement. The code is not a function body: leave out \`return\`, the value of the last expression is the result (\`await cua.getState()\`). Nothing ran.`
      // The whole message, then of the stack only the script's own lines: the others are this file's.
      const lines = said.split('\n'), stack = lines.findIndex(line => /^\s+at /.test(line))
      return stack < 0 ? said : [...lines.slice(0, stack), ...lines.slice(stack).filter(line => line.includes('<anonymous>:'))].join('\n')
    }
    if (result.objectId) await post('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: 'function () { __write(this) }' })
    else if (result.type !== 'undefined') write(result.value)
    return undefined
  }
  process.on('disconnect', () => process.exit())
  process.on('unhandledRejection', () => { /* An action left running past its call is refused by the host; the script went on. */ })
  process.on('message', (message: Reply | { type: 'run'; id: string; code: string }) => {
    if (message.type === 'reply') {
      const call = pending.get(message.id)
      pending.delete(message.id)
      if (message.error !== undefined) call?.reject(new Error(message.error))
      else call?.resolve(message.value)
      return
    }
    const run = running = { id: message.id, output: [] }
    void evaluate(message.code).catch((error: unknown) => String(error)).then(error => {
      running = undefined
      send({ type: 'done', run: run.id, output: run.output, error })
    })
  })
}

type ComputerOutput = ({ text: string } | { image: string })[]
/** What a js call gives: what it wrote, and the script's own error when it threw. */
export interface ComputerRun { output: ComputerOutput; error?: string }
type Dispatch = (command: unknown, signal: AbortSignal) => Promise<unknown>

/** After a call is cancelled, how long the script has to notice before its process is ended. */
const GRACE_MS = 1_000
const LOST = 'Its process was ended, so its variables are gone.'

function launch(): ChildProcess {
  return spawn(process.execPath, ['-e', `(${worker.toString()})(require)`], {
    // Windows cannot start a process without SystemRoot; nothing else is passed on.
    env: { ELECTRON_RUN_AS_NODE: '1', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
    cwd: tmpdir(), stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
  })
}

export function createComputerRepl(dispatch: Dispatch, lifetime: AbortSignal) {
  let child: ChildProcess | undefined
  let current: { id: string; signal: AbortSignal; late(): string; end(result: ComputerRun | Error): void } | undefined
  function reset(reason = `The script was reset. ${LOST}`) {
    const ended = child
    child = undefined
    ended?.kill('SIGKILL')
    current?.end(new Error(reason))
  }
  lifetime.addEventListener('abort', () => reset(), { once: true })
  function open(): ChildProcess {
    const opened = child = launch()
    const gone = () => { if (child === opened) reset(`The script's process stopped. ${LOST}`) }
    opened.once('error', gone).once('exit', gone)
    // One action at a time, in the order the script asked.
    let last: Promise<unknown> = Promise.resolve()
    opened.on('message', (message: { type?: unknown; run?: unknown; id?: unknown; command?: unknown; output?: unknown; error?: unknown }) => {
      const run = current
      if (child !== opened || !run || message?.run !== run.id) return
      if (message.type === 'done') {
        const error = [run.signal.aborted ? run.late() : '', message.error].filter(Boolean).join(' ')
        run.end({ output: message.output as ComputerOutput, ...(error ? { error } : {}) })
      } else if (message.type === 'command') {
        const reply = (answer: object) => { if (opened.connected) opened.send({ type: 'reply', id: message.id, ...answer }, () => {}) }
        last = last.then(async () => {
          run.signal.throwIfAborted()
          return dispatch(message.command, run.signal)
        }).then(value => reply({ value }), (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }))
      }
    })
    return opened
  }
  return {
    reset,
    async run(code: string, timeoutMs: number, request: AbortSignal): Promise<ComputerRun> {
      lifetime.throwIfAborted()
      request.throwIfAborted()
      if (current) throw new Error('Another js call is still running in this session')
      const timeout = AbortSignal.timeout(timeoutMs)
      const signal = anySignal([request, timeout])
      const process = child ?? open()
      const late = () => timeout.aborted ? `The script ran past ${timeoutMs} ms.` : 'The call was stopped.'
      let grace: NodeJS.Timeout | undefined
      const stop = () => { grace = setTimeout(() => reset(`${late()} ${LOST}`), GRACE_MS) }
      signal.addEventListener('abort', stop, { once: true })
      try {
        return await new Promise<ComputerRun>((resolve, reject) => {
          const id = randomUUID()
          current = { id, signal, late, end: result => result instanceof Error ? reject(result) : resolve(result) }
          process.send({ type: 'run', id, code }, error => { if (error) reject(error) })
        })
      } finally {
        current = undefined
        signal.removeEventListener('abort', stop)
        clearTimeout(grace)
      }
    },
  }
}
