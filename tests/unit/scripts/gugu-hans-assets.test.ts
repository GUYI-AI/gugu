import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { expect, it } from 'vitest'
import { phoneFiles } from '../../../scripts/build/phone-web-dir.mts'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const fonts = 'apps/desktop/src/styles/fonts/gugu-hans'
const css = 'gugu-hans.font-face.css'
const faces = {
  common: '372b29a2e86e3e3af079ce1e461b478b50891470c82a3b6eac70cf8c54eb18ff',
  rare: '44ce8960d2a885d664195b82ede886d85b24aa95e416b83df621926422ac4f21',
  extended: 'dbd1b23da38a9c93932a7b41cbd67f78d6a33a9b8bdc243c79cb8c4f8a66f2f5',
}
const notices = {
  'gugu-hans.OFL.txt': '1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9',
  'gugu-hans-extended.OFL.txt': '6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2',
}
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

it('keeps the approved three fonts and OFL notices in the ordinary desktop and Capacitor asset graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gugu-hans-assets-'))
  try {
    const entries = ['index.html', 'session-embedded.html']
    mkdirSync(join(root, 'fonts'))
    for (const name of [css, ...Object.keys(faces).map(part => `gugu-hans-${part}.woff2`)]) {
      cpSync(join(repo, fonts, name), join(root, 'fonts', name))
    }
    mkdirSync(join(root, 'public/fonts/gugu-hans'), { recursive: true })
    for (const name of Object.keys(notices)) {
      cpSync(join(repo, 'public/fonts/gugu-hans', name), join(root, 'public/fonts/gugu-hans', name))
    }
    for (const entry of entries) {
      writeFileSync(join(root, entry), `<!doctype html><html><head><link rel="stylesheet" href="./fonts/${css}"></head><body>消息</body></html>`)
    }
    await build({ root, configFile: false, base: './', logLevel: 'silent', build: { rollupOptions: { input: entries.map(name => join(root, name)) } } })
    const dist = join(root, 'dist')
    const files = readdirSync(dist, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name).slice(dist.length + 1).replaceAll('\\', '/'))
    const read = (path: string) => readFileSync(join(dist, path), 'utf8')
    const mobile = phoneFiles(files, read, entries[1]!)
    for (const entry of entries) expect(read(entry)).toMatch(/assets\/[^"]+\.css/)
    for (const [part, hash] of Object.entries(faces)) {
      const paths = files.filter(path => path.startsWith(`assets/gugu-hans-${part}-`) && path.endsWith('.woff2'))
      expect(paths).toHaveLength(1)
      expect(sha256(join(dist, paths[0]!))).toBe(hash)
      expect(mobile.has(paths[0]!)).toBe(true)
    }
    for (const [name, hash] of Object.entries(notices)) {
      const path = `fonts/gugu-hans/${name}`
      expect(sha256(join(dist, path))).toBe(hash)
      expect(mobile.has(path)).toBe(true)
    }
    expect(mobile.has(entries[1]!)).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
