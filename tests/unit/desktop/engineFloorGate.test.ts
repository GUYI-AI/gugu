// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseEmdashManifest } from '../../../apps/desktop/src/components/sessionpage/emdash-manifest'
import { ENGINE_APIS, ENGINE_FLOOR, ENGINE_FLOOR_BUILD_TARGET } from '../../../scripts/build/engine-floor.mts'
import { renderEngineFloorGate } from '../../../scripts/build/startup-first-frame.mts'

/**
 * @@@engine-floor: an engine below ENGINE_FLOOR gets one plain page before the app loads.
 * Runs the real inline script against stubbed engine capabilities and the Capacitor bridge.
 */
const entries = ['index.html', 'session-embedded.html']
const template = (entry: string) => readFileSync(resolve(process.cwd(), 'apps/desktop', entry), 'utf8')
const fragment = template('src/lib/engine-floor-gate.html')
const entryHtml = (entry: string) => renderEngineFloorGate(template(entry), fragment)
const gateOf = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .find(match => match[1].includes('<plaintext hidden>'))
const gate = gateOf(entryHtml('index.html'))?.[1]

function run(options: {
  supported: boolean
  language: string
  android?: boolean
  ios?: boolean
  desktopIpad?: boolean
  lookbehind?: boolean
  userActivation?: boolean
  entry?: string
}) {
  document.body.innerHTML = ''
  const write = vi.spyOn(document, 'write').mockImplementation(() => {})
  // The page builds itself once parsing ends; call that listener directly so no test leaves one behind.
  const loaded: (() => void)[] = []
  vi.spyOn(document, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'DOMContentLoaded') loaded.push(listener as () => void)
  })
  const nativePromise = vi.fn((_plugin: string, method: string) =>
    Promise.resolve(method === 'startupContext' ? { enabled: true, attemptId: 'attempt-1' } : undefined))
  const engine = {
    CSSLayerBlockRule: options.supported ? class CSSLayerBlockRule {} : undefined,
    Capacitor: options.android || options.ios
      ? { getPlatform: () => options.android ? 'android' : 'ios', nativePromise }
      : undefined,
  }
  const browser = {
    language: options.language,
    userAgent: options.desktopIpad ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X)' : 'Mozilla/5.0',
    platform: options.desktopIpad ? 'MacIntel' : '',
    maxTouchPoints: options.desktopIpad ? 5 : 0,
    ...(options.userActivation === false ? {} : { userActivation: { isActive: false, hasBeenActive: false } }),
  }
  const regexp = options.lookbehind === false
    ? class extends RegExp {
      constructor(pattern: string) {
        if (pattern.includes('(?<=')) throw new SyntaxError('Lookbehind is unavailable')
        super(pattern)
      }
    }
    : RegExp
  const entry = options.entry ?? 'index.html'
  const script = gateOf(entryHtml(entry))?.[1]
  if (!script) throw new Error(`engine-floor gate script not found in ${entry}`)
  new Function('window', 'navigator', 'RegExp', script)(engine, browser, regexp)
  loaded.forEach(listener => listener())
  return { write, nativePromise }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('engine floor gate', () => {
  it.each(entries)('lets a supported engine load %s untouched', (entry) => {
    const { write, nativePromise } = run({ entry, supported: true, language: 'zh-CN', android: true })
    expect(write).not.toHaveBeenCalled()
    expect(nativePromise).not.toHaveBeenCalled()
    expect(document.body.textContent).toBe('')
  })

  it('stops an old Android WebView, explains the update, and hands the native splash a content frame', async () => {
    const { write, nativePromise } = run({ supported: false, language: 'zh-CN', android: true })
    expect(write).toHaveBeenCalledWith('<plaintext hidden>')
    expect(document.querySelector('h1')?.textContent).toBe('需要更新 Android System WebView')
    expect(document.querySelector('a')?.getAttribute('href'))
      .toBe('https://play.google.com/store/apps/details?id=com.google.android.webview')
    await vi.waitFor(() => expect(nativePromise).toHaveBeenCalledTimes(2))
    expect(nativePromise.mock.calls[1]).toEqual(['GuguShellChrome', 'startupContentReady', { attemptId: 'attempt-1' }])
  })

  it('tells an old browser elsewhere to update, in English, without a store link', () => {
    const { write } = run({ supported: false, language: 'en-US', android: false })
    expect(write).toHaveBeenCalledWith('<plaintext hidden>')
    expect(document.querySelector('h1')?.textContent).toBe('Update your browser')
    expect(document.querySelector('a')).toBeNull()
  })

  it.each(entries)('runs the same classic script before any module or modulepreload in %s', (entry) => {
    const html = entryHtml(entry)
    const script = gateOf(html)
    expect(script).toBeDefined()
    expect(script?.[1]).toBe(gate)
    expect(script?.index).toBeLessThan(html.search(/<(?:script\b[^>]*\btype="module"|link\b[^>]*\brel="modulepreload")/))
  })

  it('keeps the gate ahead of a preload inserted before the template marker', () => {
    const preload = '<link rel="modulepreload" href="/entry.js">'
    const html = renderEngineFloorGate(template('index.html').replace('<head>', '<head>\n' + preload), fragment)
    expect(gateOf(html)?.index).toBeLessThan(html.indexOf(preload))
  })

  it('preserves the application module for the host that reads the embedded HTML as a manifest', () => {
    expect(parseEmdashManifest(entryHtml('session-embedded.html')).moduleScripts)
      .toEqual(['./src/session/renderer/embedded.tsx'])
  })

  it.each(entries)('stops when lookbehind construction fails even with CSS layers and user activation in %s', (entry) => {
    const { write } = run({ entry, supported: true, lookbehind: false, language: 'en-US' })
    expect(write).toHaveBeenCalledWith('<plaintext hidden>')
    expect(document.querySelector('h1')?.textContent).toBe('Update your browser')
  })

  it.each(entries)('stops on a missing user activation API and explains the iPadOS update in %s', (entry) => {
    const { write } = run({ entry, supported: true, userActivation: false, desktopIpad: true, language: 'en-US' })
    expect(write).toHaveBeenCalledWith('<plaintext hidden>')
    expect(document.querySelector('p')?.textContent).toContain('iPadOS 16.4')
  })

  it('tells a native iOS user to update their system in Chinese', () => {
    const { write, nativePromise } = run({ supported: true, lookbehind: false, language: 'zh-CN', ios: true })
    expect(write).toHaveBeenCalledWith('<plaintext hidden>')
    expect(document.querySelector('p')?.textContent).toContain('iOS 或 iPadOS 16.4')
    expect(document.querySelector('a')).toBeNull()
    expect(nativePromise).not.toHaveBeenCalled()
  })

  it('probes the capabilities that set Chrome 99 and Safari 16.4 as the floor', () => {
    expect(ENGINE_FLOOR).toEqual({ chrome: 99, safari: 16.4 })
    const probed = Object.values(ENGINE_APIS).filter(api => api.probe && gate!.includes(api.probe))
    expect(probed.length).toBeGreaterThan(0)
    expect(Math.max(...probed.map(api => api.chrome))).toBe(ENGINE_FLOOR.chrome)
    expect(Math.max(...probed.map(api => api.safari))).toBe(ENGINE_FLOOR.safari)
    expect(ENGINE_FLOOR_BUILD_TARGET).toEqual([`chrome${ENGINE_FLOOR.chrome}`, `safari${ENGINE_FLOOR.safari}`])
    expect(readFileSync(resolve(process.cwd(), 'vite.config.mts'), 'utf8')).toContain('target: ENGINE_FLOOR_BUILD_TARGET,')
  })

  it('loads exactly the polyfill modules the floor table names, first in every entry', () => {
    const imported = [...readFileSync(resolve(process.cwd(), 'apps/desktop/src/lib/engine-polyfills.ts'), 'utf8')
      .matchAll(/^import '(.+?)'/gm)].map(m => m[1]).sort()
    expect(imported).toEqual([...new Set(Object.values(ENGINE_APIS).flatMap(api => api.polyfill ?? []))].sort())
    const moduleScripts = (entry: string) => [...readFileSync(resolve(process.cwd(), entry), 'utf8')
      .matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map(match => match[1])
    expect(moduleScripts('apps/desktop/index.html')[0]).toMatch(/src\/lib\/engine-polyfills\.ts$/)
    expect(moduleScripts('apps/desktop/session-embedded.html')).toEqual(['./src/session/renderer/embedded.tsx'])
    const embeddedEntry = readFileSync(resolve(process.cwd(), 'apps/desktop/src/session/renderer/embedded.tsx'), 'utf8')
    expect(embeddedEntry).toMatch(/^import '@\/lib\/engine-polyfills';/)
  })
})
// Temporary routing probe 3; this PR is closed without merging.
