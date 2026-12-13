const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { createNativeAddonBuildEnv } = require('./native-addon-build-policy.cjs')

const NATIVE_MODULES = 'better-sqlite3,node-pty'

/**
 * @@@conpty-payload — node-pty 的 Windows 传输要用**它自己带的那份 ConPTY**
 * (`useConptyDll`,理由见 packages/session-core/src/pty/node/conpty.ts),而
 * `conpty.node` 是按**自己旁边**的 `conpty\conpty.dll` 去加载它的。
 *
 * npm/pnpm 装出来的包里 `build/Release/conpty/` 本来是有的,但 `electron-rebuild
 * --build-from-source` 会把整个 `build/Release` 重新生成 —— 只产出 `.node`,
 * 不带这一层。重建之后如果不补回来,Windows 上每一条 pty 都会死在
 * `Failed to load conpty.dll`,而那时人在看的是「会话页起不来会话」。
 */
function restoreWindowsConptyPayload({
  platform = process.platform,
  arch = process.arch,
  root = process.cwd(),
} = {}) {
  if (platform !== 'win32') return null
  const ptyRoot = path.dirname(path.dirname(require.resolve('node-pty', { paths: [root] })))
  const from = path.join(ptyRoot, 'prebuilds', `win32-${arch}`, 'conpty')
  const to = path.join(ptyRoot, 'build', 'Release', 'conpty')
  if (!fs.existsSync(path.join(from, 'conpty.dll'))) {
    throw new Error(`[rebuild-native] node-pty 没有随包的 ConPTY:${from}/conpty.dll 不存在`)
  }
  fs.rmSync(to, { recursive: true, force: true })
  fs.cpSync(from, to, { recursive: true })
  console.log(`[rebuild-native] restored node-pty ConPTY payload -> ${to}`)
  return to
}

/** Root of an installed native package (its main file sits in `lib/`). */
function nativePackageRoot(name, root) {
  return path.dirname(path.dirname(require.resolve(name, { paths: [root] })))
}

/**
 * @@@native-rebuild-cache - The from-source rebuild of NATIVE_MODULES costs 1-2 min per arch and gives the same
 * bytes whenever its inputs are the same. With GUGU_NATIVE_REBUILD_CACHE set (a persistent directory on a CI
 * runner), the `build/Release` trees are kept per key and copied back on a hit. The key is every input of the
 * compile: target platform and arch, the Electron version (ABI and headers), the lockfile (module versions and
 * the toolchain packages), the compile-flag policy and the caller's CXXFLAGS. Unset, every build rebuilds.
 * A miss rebuilds exactly as before and then stores the result.
 */
function nativeRebuildCacheKey({ root, platform, arch, env = process.env }) {
  const electron = JSON.parse(fs.readFileSync(require.resolve('electron/package.json', { paths: [root] }), 'utf8')).version
  const hash = createHash('sha256')
  for (const part of [
    NATIVE_MODULES, platform, arch, electron, env.CXXFLAGS ?? '',
    fs.readFileSync(path.join(root, 'pnpm-lock.yaml')),
    fs.readFileSync(path.join(__dirname, 'native-addon-build-policy.cjs')),
  ]) hash.update(part).update('\0')
  return `${platform}-${arch}-${hash.digest('hex').slice(0, 32)}`
}

function cachedNativeRebuild({ root, platform, arch, env = process.env, rebuild }) {
  const cacheDir = env.GUGU_NATIVE_REBUILD_CACHE
  if (!cacheDir) return rebuild()
  const key = nativeRebuildCacheKey({ root, platform, arch, env })
  const entry = path.join(cacheDir, key)
  const modules = NATIVE_MODULES.split(',')
  if (modules.every(name => fs.existsSync(path.join(entry, name)))) {
    for (const name of modules) {
      const release = path.join(nativePackageRoot(name, root), 'build', 'Release')
      fs.rmSync(release, { recursive: true, force: true })
      fs.cpSync(path.join(entry, name), release, { recursive: true })
    }
    console.log(`[native-rebuild-cache] hit ${key}: restored ${modules.join(', ')} build/Release`)
    return
  }
  console.log(`[native-rebuild-cache] miss ${key}: rebuilding from source`)
  rebuild()
  // Stage then rename, so an interrupted copy never becomes a hit.
  const staging = `${entry}.tmp-${process.pid}`
  fs.rmSync(staging, { recursive: true, force: true })
  for (const name of modules) {
    fs.cpSync(path.join(nativePackageRoot(name, root), 'build', 'Release'), path.join(staging, name), { recursive: true })
  }
  fs.rmSync(entry, { recursive: true, force: true })
  fs.renameSync(staging, entry)
  // One entry per platform-arch: an older key can never be hit again once its inputs changed.
  for (const name of fs.readdirSync(cacheDir)) {
    if (name !== key && name.startsWith(`${platform}-${arch}-`)) fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true })
  }
  console.log(`[native-rebuild-cache] stored ${key}`)
}

function runNativeRebuild({
  platform = process.platform,
  env = process.env,
  spawn = spawnSync,
} = {}) {
  const command = 'electron-rebuild'
  // --build-from-source:同 electron-builder.cjs 的 native-abi-owner hook(run 29914453877 实证)——
  // @electron/rebuild 默认先走 prebuild 下载路径,墙内 runner 上会在几秒内静默用错架构/错 ABI 的
  // 预编译二进制冒充「Rebuild Complete」。#4401 这次的 CI 覆盖闸(linux-native-rebuild)整个存在
  // 意义就是逼一次真编译;不带这个 flag,一旦上游给 Electron 44 发布 prebuild,闸会退化成几秒的
  // 下载,不再实际验证 GCC 能不能编过 Electron 头,覆盖缺口原样复发。
  const args = ['-f', '--build-from-source', '--only', NATIVE_MODULES]
  const result = spawn(command, args, {
    cwd: process.cwd(),
    env: createNativeAddonBuildEnv(platform, env),
    shell: platform === 'win32',
    stdio: 'inherit',
  })

  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`[rebuild-native] electron-rebuild exited with status ${result.status ?? 'unknown'}`)
  }

  restoreWindowsConptyPayload({ platform })
}

module.exports = {
  NATIVE_MODULES,
  cachedNativeRebuild,
  nativeRebuildCacheKey,
  restoreWindowsConptyPayload,
  runNativeRebuild,
}

if (require.main === module) {
  try {
    runNativeRebuild()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
