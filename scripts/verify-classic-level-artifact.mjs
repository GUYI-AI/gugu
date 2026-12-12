#!/usr/bin/env node
// Desktop: ELECTRON_RUN_AS_NODE=1 <packaged Electron executable> <this script> <resources/app directory> <arch>.
// Android: node <this script> --phone <extracted APK assets/public directory>.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

async function verifyPhone(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name)
    assert(!entry.isSymbolicLink(), 'unexpected link in packaged phone assets')
    if (entry.isDirectory()) await verifyPhone(target)
    else {
      assert(!/classic-level|\.node$/.test(entry.name), 'native dependency in packaged phone assets')
      if (/\.(?:m?js|cjs|html)$/.test(entry.name)) {
        assert(!/classic-level/.test(await readFile(target, 'utf8')), 'native dependency referenced by packaged phone assets')
      }
    }
  }
}

async function verifyDesktop(appDirectory, expectedArch) {
  assert(process.versions.electron, 'run using the packaged Electron executable')
  assert.equal(process.arch, expectedArch, 'artifact is not running its target architecture')
  const app = await realpath(appDirectory)
  const require = createRequire(path.join(app, 'package.json'))
  const packageRoot = path.dirname(require.resolve('classic-level'))
  const installed = await realpath(path.join(app, 'node_modules', 'classic-level'))
  assert.equal(await realpath(packageRoot), installed)
  assert(installed.startsWith(path.join(app, 'node_modules') + path.sep), 'classic-level resolved outside the artifact')
  assert.equal(require(path.join(packageRoot, 'package.json')).version, '3.0.0')
  const pkgRequire = createRequire(path.join(packageRoot, 'package.json'))
  const selected = await realpath(pkgRequire('node-gyp-build').path(packageRoot))
  assert(selected.startsWith(path.join(installed, 'prebuilds') + path.sep), 'native binding is not an artifact prebuild')
  assert(!selected.split(path.sep).includes('app.asar'), 'native binding is inside an ASAR archive')
  const before = Object.keys(require.cache)
  assert(!before.includes(selected), 'native binding was loaded before the explicit probe')
  const probe = await mkdtemp(path.join(tmpdir(), 'gugu-native-level-proof-'))
  try {
    const { ClassicLevel } = require('classic-level')
    const level = new ClassicLevel(probe)
    try {
      await level.open()
      await level.put('fixture', 'native read/write verified')
      assert.equal(await level.get('fixture'), 'native read/write verified')
    } finally { await level.close() }
    assert(Object.keys(require.cache).includes(selected), 'loaded binding differed from the artifact prebuild')
    console.log(JSON.stringify({ platform: process.platform, arch: process.arch, electron: process.versions.electron,
      napi: process.versions.napi, unpackedPrebuild: path.relative(app, selected), readWrite: true }))
  } finally { await rm(probe, { recursive: true, force: true }) }
}

const [target, archOrDirectory] = process.argv.slice(2)
if (!target || !archOrDirectory) throw new Error('Pass the packaged resources/app directory and expected architecture, or --phone and extracted phone assets')
if (target === '--phone') {
  await verifyPhone(archOrDirectory)
  console.log('Packaged phone assets do not contain or reference classic-level')
} else {
  await verifyDesktop(target, archOrDirectory)
}
