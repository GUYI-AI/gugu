// Compiles the desktop's TURN relay (apps/desktop/turn-relay) for every platform into <out> and checks each binary
// against scripts/turn-relay-release.json: CI runs it, and so does the workflow that publishes those binaries. The build
// is reproducible (pinned Go, no paths, build id or VCS stamp), so a changed source needs new pins and a new version.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const release = JSON.parse(readFileSync(join(root, 'scripts', 'turn-relay-release.json'), 'utf8'))
const out = process.argv[2]
if (!out) throw new Error('Usage: compile-turn-relay.mjs <out directory>')
const differs = []
for (const [target, pin] of Object.entries(release.assets)) {
  const [platform, arch] = target.split('-')
  const file = resolve(out, pin.asset)
  execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w -buildid=', '-o', file, '.'], {
    cwd: join(root, 'apps', 'desktop', 'turn-relay'),
    env: {
      ...process.env, CGO_ENABLED: '0', GOTOOLCHAIN: `go${release.go}`,
      GOOS: { darwin: 'darwin', win32: 'windows', linux: 'linux' }[platform], GOARCH: { x64: 'amd64', arm64: 'arm64' }[arch],
    },
    stdio: 'inherit',
  })
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
  console.log(`${sha256}  ${pin.asset}`)
  if (sha256 !== pin.sha256) differs.push(pin.asset)
}
if (differs.length) throw new Error(`Not the pinned binaries (scripts/turn-relay-release.json): ${differs.join(', ')}`)
