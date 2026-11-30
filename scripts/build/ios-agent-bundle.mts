import { join } from 'node:path'
import type { BuildOptions } from 'esbuild'

/** The iOS host runtime's esbuild options. The build and its test share them, so the test bundles exactly what ships. */
export function iosAgentBundle(root: string, tooling: string, bootstrap: string): BuildOptions & { metafile: true } {
  return { banner: { js: bootstrap }, entryPoints: [join(root, 'apps/mobile/runtime/ios/agent.mjs')],
    bundle: true, platform: 'browser', target: 'safari15', format: 'iife', minify: true,
    alias: { '@capacitor/core': join(root, 'apps/mobile/runtime/ios/calendar-bridge.mjs'),
      '@gugu/session-shared/logger': join(root, 'packages/session-shared/src/logger/redact.ts') },
    nodePaths: [join(root, 'apps/mobile/node_modules'), join(tooling, 'node_modules')], metafile: true }
}

/** The iOS JavaScript runtime is not Node: a bundled `node:` module or the Pi coding agent cannot run there. */
export const nodeOnlyInputs = (inputs: string[]): string[] => inputs.filter((path) => path.startsWith('node:') || path.includes('pi-coding-agent/'))
