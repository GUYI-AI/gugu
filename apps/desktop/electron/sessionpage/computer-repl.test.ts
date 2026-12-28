import { expect, it } from 'vitest'
import { createComputerRepl } from './computer-repl'

it('a script with `return` is told how to write it, and the corrected one runs', async () => {
  const lifetime = new AbortController()
  const repl = createComputerRepl(async () => ({ apps: [] }), lifetime.signal)
  try {
    const refused = await repl.run('return await cua.getState()', 20_000, new AbortController().signal)
    expect(refused.error).toContain('Illegal return statement')
    expect(refused.error).toContain('leave out `return`')
    expect(await repl.run('await cua.getState()', 20_000, new AbortController().signal)).toEqual({ output: [{ text: '{ apps: [] }' }] })
  } finally {
    lifetime.abort()
  }
})
