// @@@bundle-tmux - Put the tmux the desktop app ships in tmux-bundle/: tmux's own pinned static build, the one
// gugu-server ships, so nothing it needs has to be on the person's computer. `--arch` picks the target
// (electron-builder.cjs passes it for the Mac). Windows ships psmux instead (scripts/build-psmux-bundle.mjs).
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertTmuxOpensWithoutHomebrew, unpackPinnedTmux } from './pinned-tmux.mjs'

const outDir = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'tmux-bundle')
rmSync(outDir, { recursive: true, force: true })

if (process.platform === 'win32') process.exit(0)

const arch = process.argv.includes('--arch') ? process.argv[process.argv.indexOf('--arch') + 1] : process.arch
const binary = unpackPinnedTmux({ platform: process.platform, arch, directory: outDir })
if (process.platform === 'darwin') {
  const archs = execFileSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' }).trim()
  if (archs !== { arm64: 'arm64', x64: 'x86_64' }[arch]) throw new Error(`tmux for darwin-${arch} is built for ${archs}`)
  assertTmuxOpensWithoutHomebrew(binary)
}
console.log(`[build-tmux] bundled tmux for ${process.platform}-${arch}`)
