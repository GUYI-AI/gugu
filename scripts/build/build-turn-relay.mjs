// The desktop's TURN relay for computers added over SSH (apps/desktop/turn-relay): the build takes the binary published
// for the version pinned in scripts/turn-relay-release.json, checks its sha256, and places it in
// turn-relay-bundle/<os>-<arch>/, which electron-builder ships as extraResources. Same cache as mise and frpc.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultMiseCacheDir, obtainMiseArchive } from './mise-archive-cache.mts'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const release = JSON.parse(readFileSync(join(root, 'scripts', 'turn-relay-release.json'), 'utf8'))
const value = (flag, fallback) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback)
const platform = value('--platform', process.platform)
const arch = value('--arch', process.arch)
const target = release.assets[`${platform}-${arch}`]
if (!target) throw new Error(`No pinned TURN relay for ${platform}-${arch}`)
const destination = join(root, 'turn-relay-bundle', `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[platform]}-${arch}`)
const binary = join(destination, platform === 'win32' ? 'gugu-turn-relay.exe' : 'gugu-turn-relay')

const downloaded = obtainMiseArchive({
  cacheDir: defaultMiseCacheDir(),
  downloadBase: 'https://download.gugu.nextmind.space/releases/vendor/turn-relay',
  mirrorBase: 'https://github.com/GUYI-AI/gugu/releases/download/turn-relay',
  version: release.version,
  asset: target.asset,
  sha256: target.sha256,
})
rmSync(destination, { recursive: true, force: true })
mkdirSync(destination, { recursive: true })
copyFileSync(downloaded, binary)
copyFileSync(join(root, 'apps', 'desktop', 'turn-relay', 'THIRD_PARTY_LICENSES'), join(destination, 'THIRD_PARTY_LICENSES'))
chmodSync(binary, 0o755)
console.log(`[build-turn-relay] bundled TURN relay v${release.version} for ${platform}-${arch}`)
