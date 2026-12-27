import * as windowCalls from '../../apps/desktop/electron/foundation/server/window-calls'
import type { WindowCapabilities } from '../../apps/desktop/electron/server/window-capabilities'

type Answers = { [K in keyof WindowCapabilities]?: (ask: WindowCapabilities[K]['ask']) => unknown }
const copy = (value: unknown): unknown => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
let end: (() => void) | null = null

/** Starts `run` as the window's own process does, in a test whose one process plays both. */
export function asWindow<T>(run: () => T): T {
  const mode = process.env.GUGU_SERVER_MODE
  process.env.GUGU_SERVER_MODE = '0'
  try { return run() } finally { if (mode === undefined) delete process.env.GUGU_SERVER_MODE; else process.env.GUGU_SERVER_MODE = mode }
}

/**
 * From here on this process is an account's of this computer, and `answers` is its window: every question and answer
 * crosses window-calls.ts as over the link, copied, an error as its code and message. `null`: the window is here again.
 * `calls`: the module the code under test loaded, in a file that resets its modules.
 */
export function windowOverLink(answers: Answers | null, calls: Pick<typeof windowCalls, 'attachWindowLink'> = windowCalls): void {
  end?.()
  end = null
  if (!answers) return
  const before = { GUGU_SERVER_MODE: process.env.GUGU_SERVER_MODE, GUGU_DEVICE_KIND: process.env.GUGU_DEVICE_KIND }
  Object.assign(process.env, { GUGU_SERVER_MODE: '1', GUGU_DEVICE_KIND: 'desktop' })
  const link = calls.attachWindowLink((sent) => {
    const { request_id, method, params } = sent as { request_id: string; method: keyof Answers; params: unknown }
    const answer = answers[method] as ((ask: unknown) => unknown) | undefined
    void (async () => { if (!answer) throw new Error(`This test's window answers no ${method}`); return answer(copy(params)) })().then(
      result => link.reply({ request_id, result: copy(result) }),
      (error: { code?: string; message?: string }) => link.reply({ request_id, error: { code: error.code ?? 'window_failed', message: error.message } }))
  })
  end = () => {
    link.detach()
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value
  }
}
