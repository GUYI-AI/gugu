// @@@pinned-tmux - tmux's own static builds (tmux/tmux-builds), version and SHA-256 pinned in scripts/gugu-server/tmux-release.json.
// The Mac app and gugu-server both ship these. The archive goes through the content-addressed cache mise uses, so a
// warm cache needs no network (CI seeds it with seed-mise-cache.sh --pin and mounts it read-only in containers).
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultMiseCacheDir, obtainMiseArchive } from './mise-archive-cache.mts'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

/** Puts the pinned tmux for this target in `directory` and returns the path of the executable. */
export function unpackPinnedTmux({ platform, arch, directory }) {
  const release = JSON.parse(readFileSync(join(root, 'scripts', 'gugu-server', 'tmux-release.json'), 'utf8'))
  const pin = release.assets[`${platform}-${arch}`]
  if (!pin) throw new Error(`tmux-release.json has no ${platform}-${arch}`)
  const archive = obtainMiseArchive({
    cacheDir: defaultMiseCacheDir(),
    downloadBase: 'https://download.gugu.nextmind.space/releases/vendor/tmux',
    version: release.version,
    asset: pin.asset,
    sha256: pin.sha256,
  })
  mkdirSync(directory, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '-C', directory], { stdio: 'inherit' })
  const binary = join(directory, 'tmux')
  if (!existsSync(binary)) throw new Error(`${pin.asset} has no tmux executable`)
  chmodSync(binary, 0o755)
  return binary
}

/**
 * Opens a real tmux window with everything a package manager installs hidden, as on a Mac without Homebrew. `tmux -V`
 * passes there even when tmux cannot open a window, because it never reads the terminal database.
 */
export function assertTmuxOpensWithoutHomebrew(binary) {
  const sockets = mkdtempSync('/tmp/gugu-tmux-')
  const profile = '(version 1)(allow default)(deny file-read* (subpath "/opt/homebrew") (subpath "/usr/local") (subpath "/opt/local"))'
  const env = { HOME: sockets, PATH: '/usr/bin:/bin', TERM: 'xterm-256color', LANG: 'en_US.UTF-8', TMUX_TMPDIR: sockets }
  let shown
  try {
    // `script` gives tmux the terminal it needs; the window prints one line and closes, which ends tmux too.
    shown = execFileSync('/usr/bin/script', ['-q', '/dev/null', '/usr/bin/sandbox-exec', '-p', profile, binary, '-f', '/dev/null',
      'new-session', 'printf gugu-window-%s open; sleep 1'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 20_000 })
  } catch (error) {
    throw new Error(`${binary} did not open a window without Homebrew: ${String(error.stdout ?? '').trim() || error.message}`, { cause: error })
  } finally {
    rmSync(sockets, { recursive: true, force: true })
  }
  if (!shown.includes('gugu-window-open')) throw new Error(`${binary} did not open a window without Homebrew: ${shown.trim()}`)
}
