// The names in a report's stacks come from the production bundler. A small component tree is built with the renderer's
// own output settings, minified, rendered with production React, and the stacks it really throws are read back.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { build, loadConfigFromFile, type Rollup } from 'vite'
import { afterAll, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const dir = mkdtempSync(join(root, 'node_modules/.crash-stacks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const ENTRY = `
import { Component, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
function readMissingName(card) { return card.owner.name }
function AgentCardFixture() { return h('b', null, readMissingName({})) }
function PhoneChatFixture() { return h('div', null, h(AgentCardFixture)) }
class FixtureBoundary extends Component {
  state = {}
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error, info) { window.caught = { stack: error.stack, componentStack: info.componentStack } }
  render() { return this.state.failed ? null : this.props.children }
}
createRoot(document.body, { onCaughtError() {} }).render(h(FixtureBoundary, null, h(PhoneChatFixture)))
`

it('keeps component and function names in the stacks of a production build', async () => {
  const config = await loadConfigFromFile({ command: 'build', mode: 'production' }, join(root, 'vite.config.mts'))
  const output = config!.config.build!.rolldownOptions?.output ?? config!.config.build!.rollupOptions?.output
  const { keepNames } = output as { keepNames?: boolean }
  writeFileSync(join(dir, 'entry.js'), ENTRY)
  const built = await build({
    configFile: false, root: dir, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, lib: { entry: join(dir, 'entry.js'), formats: ['iife'], name: 'fixture' }, minify: true, rolldownOptions: { output: { keepNames } } },
  })
  const code = ([built].flat()[0] as Rollup.RollupOutput).output[0].code
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' })
  dom.window.eval(code)
  const caught = await new Promise<{ stack: string; componentStack: string }>((done, fail) => {
    const until = Date.now() + 5000
    const look = () => {
      const found = (dom.window as unknown as { caught?: { stack: string; componentStack: string } }).caught
      if (found) done(found)
      else if (Date.now() > until) fail(new Error('the fixture did not throw'))
      else setTimeout(look, 10)
    }
    look()
  })
  dom.window.close()
  expect(caught.stack).toMatch(/at readMissingName /)
  expect(caught.stack).toMatch(/at AgentCardFixture /)
  for (const name of ['AgentCardFixture', 'PhoneChatFixture', 'FixtureBoundary']) expect(caught.componentStack).toContain(name)
}, 60_000)
