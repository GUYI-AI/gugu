import { join } from 'node:path'
import type { BuildOptions, Metafile } from 'esbuild'

export function mobileAgentBundleOptions(root: string): BuildOptions {
  return {
    platform: 'node', target: 'node24', format: 'esm', metafile: true,
    conditions: ['gugu-mobile-node'],
    alias: { '@capacitor/core': join(root, 'apps/mobile/runtime/phone-capacitor.mjs') },
    banner: { js: "import { createRequire as __guguCreateRequire } from 'node:module'; const require = __guguCreateRequire(import.meta.url);" },
  }
}

export function assertMobileRecordIndex(metafile: Metafile) {
  const inputs = Object.keys(metafile.inputs)
  const imports = Object.values(metafile.outputs).flatMap(output => output.imports)
  if (!inputs.some(name => name.endsWith('/record-disk-sqlite-node.ts'))
    || !imports.some(entry => entry.external && entry.path === 'node:sqlite')) {
    throw new Error('The mobile record index must use the SQLite built into Node')
  }
  if ([...inputs, ...imports.map(entry => entry.path)].some(name => /(?:^|\/)better-sqlite3(?:@|\/|$)/.test(name))) {
    throw new Error('The mobile bundle must not include or load better-sqlite3')
  }
}
