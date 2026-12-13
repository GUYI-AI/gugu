import type { Plugin } from 'vite'

// #1931 The desktop renderer has no Node: `require` is undefined there and a Node built-in has no implementation.
// Vite resolves a built-in imported by browser code to an empty `__vite-browser-external:<name>` module, so page code
// that imports one builds and then breaks when it runs: the release contract's `node:crypto` once kept the window on the
// splash screen. This checks the modules each chunk is made of and fails the build when our own source imports a
// built-in. Dependencies are left alone: they reach built-ins from guarded fallbacks (libsodium tries
// `require("crypto")` only when `crypto.getRandomValues` is missing), which never run in the renderer.
const BROWSER_EXTERNAL = /^__vite-browser-external:(?:node:)?(.+)$/

export interface BuiltinImport { module: string; importers: readonly string[] }

/** The built-ins the given chunk modules contain that our own source imports, with who imported each. */
export function ownBuiltinImportsIn(moduleIds: Iterable<string>, importersOf: (id: string) => readonly string[] = () => []): BuiltinImport[] {
  const found: BuiltinImport[] = []
  for (const id of moduleIds) {
    const module = BROWSER_EXTERNAL.exec(id)?.[1]
    if (!module) continue
    const importers = importersOf(id).filter((importer) => !importer.replaceAll('\\', '/').includes('/node_modules/'))
    if (importers.length > 0) found.push({ module, importers })
  }
  return found
}

export function rendererNodeBuiltinGuard(root = process.cwd()): Plugin {
  return {
    name: 'gugu-renderer-node-builtin-guard',
    generateBundle(_options, bundle) {
      const importersOf = (id: string) => this.getModuleInfo(id)?.importers ?? []
      const found = Object.values(bundle).flatMap((chunk) => (chunk.type === 'chunk' ? ownBuiltinImportsIn(chunk.moduleIds, importersOf) : []))
      if (found.length > 0) {
        const short = (id: string) => id.replace(root, '').replace(/^[\\/]/, '')
        const what = found.map(({ module, importers }) => `${module} (imported by ${importers.map(short).join(', ')})`).join('; ')
        throw new Error(`[renderer-node-builtin] the renderer imports Node built-ins it does not have: ${what}. Use a web implementation in page code.`)
      }
    },
  }
}
