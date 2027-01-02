// The desktop's TURN relay for computers added over SSH (apps/desktop/turn-relay), built from source with Go for the
// target platform into turn-relay-bundle/<os>-<arch>/, which electron-builder ships as extraResources.
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const value = (flag, fallback) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : fallback)
const platform = value('--platform', process.platform)
const arch = value('--arch', process.arch)
const goos = { darwin: 'darwin', win32: 'windows', linux: 'linux' }[platform]
const goarch = { x64: 'amd64', arm64: 'arm64' }[arch]
if (!goos || !goarch) throw new Error(`No TURN relay build for ${platform}-${arch}`)
const os = { darwin: 'mac', win32: 'win', linux: 'linux' }[platform]
const output = join(root, 'turn-relay-bundle', `${os}-${arch}`, platform === 'win32' ? 'gugu-turn-relay.exe' : 'gugu-turn-relay')

try {
  execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', output, '.'], {
    cwd: join(root, 'apps', 'desktop', 'turn-relay'),
    env: { ...process.env, CGO_ENABLED: '0', GOOS: goos, GOARCH: goarch },
    stdio: 'inherit',
  })
} catch (error) {
  if (error.code === 'ENOENT') throw new Error('Building the TURN relay needs Go (https://go.dev/dl/) on PATH')
  throw error
}
