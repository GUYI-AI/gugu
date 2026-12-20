// The PR-stage form of the gugu-server package gate (runtime-packages.mts assertRuntimeSpecifiersResolve): every module
// the server's chunks resolve by path at run time is a package the server package installs. The package build runs only
// in release jobs; this runs on the main-process build every PR already makes, so a desktop-only module pulled into the
// server's chunks turns a PR red instead of a Beta.
// Usage: node scripts/checks/check-server-runtime-modules.mts [dist-electron directory]
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { packageNameOf, RUNTIME_PACKAGES, runtimeResolvedSpecifiers, serverFileWatchRuntime } from '../gugu-server/runtime-packages.mts'
import { serverChunks } from '../gugu-server/server-chunks.mts'

const distDir = resolve(process.argv[2] ?? join(import.meta.dirname, '../../apps/desktop/dist-electron'))
const installed = new Set([
  ...RUNTIME_PACKAGES,
  ...(['darwin', 'linux', 'win32'] as const).flatMap(platform => serverFileWatchRuntime(platform, 'x64').packages),
])
const { files, omitted } = serverChunks(distDir)
const missing: string[] = []
for (const file of files) {
  for (const specifier of runtimeResolvedSpecifiers(readFileSync(join(distDir, file), 'utf8'))) {
    if (!installed.has(packageNameOf(specifier))) missing.push(`${specifier} (${file})`)
  }
}
if (missing.length > 0) {
  console.error(`The gugu-server package does not install what its chunks resolve at run time:\n  ${missing.join('\n  ')}`)
  console.error('Either the server reaches desktop-only code (keep it out of the server\'s chunks, scripts/gugu-server/server-chunks.mts), or the package must install it (runtime-packages.mts RUNTIME_PACKAGES).')
  process.exit(1)
}
console.log(`gugu-server chunks: ${files.length} carried, their runtime modules all installed; left out (window only): ${omitted.join(', ')}`)
