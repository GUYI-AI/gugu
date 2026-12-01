import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { createStartupFailureHandler } from '../../../../apps/desktop/electron/process-exit'

function setup() {
  const logger = { error: vi.fn() }
  const createLogger = vi.fn(() => logger)
  const contentsRequested = vi.fn(() => false)
  const killEnginesOnCrash = vi.fn()
  const exit = vi.fn()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.lastIndexOf('}).catch(createStartupFailureHandler({')
  const end = source.indexOf('\n}))', start)
  if (start < 0 || end < 0) throw new Error('Missing desktop startup error handler')
  const handler = runInNewContext(`(${source.slice(start + '}).catch('.length, end + 3)})`, {
    createStartupFailureHandler, createLogger, contentsRequested, killEnginesOnCrash, process: { exit },
  }) as (error: Error) => void
  return { handler, logger, createLogger, contentsRequested, killEnginesOnCrash, exit }
}

describe('desktop startup failure', () => {
  it('logs the startup failure and reaps owned engines before exiting when contents never loaded', () => {
    const f = setup()
    const error = new Error('startup failed')
    f.handler(error)
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('main')
    expect(f.logger.error).toHaveBeenCalledExactlyOnceWith({ err: error }, '启动链失败')
    expect(f.killEnginesOnCrash).toHaveBeenCalledExactlyOnceWith('startup-failure')
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1)
    expect(f.logger.error.mock.invocationCallOrder[0]).toBeLessThan(f.killEnginesOnCrash.mock.invocationCallOrder[0])
    expect(f.killEnginesOnCrash.mock.invocationCallOrder[0]).toBeLessThan(f.exit.mock.invocationCallOrder[0])
  })

  it('keeps the existing renderer alive once its contents were requested', () => {
    const f = setup()
    f.contentsRequested.mockReturnValue(true)
    f.handler(new Error('startup failed'))
    expect(f.logger.error).toHaveBeenCalledOnce()
    expect(f.killEnginesOnCrash).not.toHaveBeenCalled()
    expect(f.exit).not.toHaveBeenCalled()
  })
})
