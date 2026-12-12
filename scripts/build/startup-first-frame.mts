import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const gateMarker = '<!--gugu-engine-floor-->'
const moduleResource = /<(?:script\b[^>]*\btype=["']module["']|link\b[^>]*\brel=["']modulepreload["'])/i

/** Keep the classic gate ahead of modules and preloads, including tags that Vite injects. */
export function renderEngineFloorGate(html: string, fragment: string): string {
  const markerAt = html.indexOf(gateMarker)
  if (markerAt === -1) return html
  const gate = fragment.trimStart()
  const moduleAt = html.search(moduleResource)
  if (moduleAt === -1 || markerAt < moduleAt) return html.replace(gateMarker, () => gate.trimEnd())
  return html.slice(0, moduleAt) + gate + html.slice(moduleAt).replace(gateMarker, '')
}

/** A vector poster is parsed with HTML, before React, JS chunks or async fonts. */
export function startupFirstFrame(enabled: boolean): Plugin {
  const posterFile = fileURLToPath(new URL('../../apps/desktop/src/lib/startup-motion-poster.svg', import.meta.url))
  const gateFile = fileURLToPath(new URL('../../apps/desktop/src/lib/engine-floor-gate.html', import.meta.url))
  return {
    name: 'gugu-startup-first-frame',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const withGate = renderEngineFloorGate(html, readFileSync(gateFile, 'utf8'))
        // Android creates its held host through the native startup handoff.
        if (!enabled) return withGate.replace(/<div data-gugu-boot[^>]*><!--gugu-startup-poster--><\/div>/, '')
        return withGate.replace('<!--gugu-startup-poster-->', readFileSync(posterFile, 'utf8'))
      },
    },
  }
}
