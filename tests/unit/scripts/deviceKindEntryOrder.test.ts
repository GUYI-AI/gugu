import { describe, expect, it } from 'vitest'
import { assertDeclaredBeforeChunks, DESKTOP_DECLARATION } from '../../../scripts/build/device-kind-entry-order.mts'

// The order a bundler produced for the window entry when it imported ./main statically: the shared main chunk ran first,
// main read the device kind while it loaded, and the window failed at start.
const staticImport = `require("./rolldown-runtime-a.js");\nrequire("./main-b.js");\n${DESKTOP_DECLARATION};\n`
const dynamicImport = `if (typeof globalThis.crypto === "undefined") try {} catch (_e) {}\n${DESKTOP_DECLARATION};\nPromise.resolve().then(() => require("./main-b.js"));\n`

describe('the built desktop entry declares its device kind first', () => {
  it('passes an entry that declares, then loads main', () => {
    expect(() => assertDeclaredBeforeChunks('main.js', dynamicImport)).not.toThrow()
  })
  it('fails an entry that loads a chunk before it declares', () => {
    expect(() => assertDeclaredBeforeChunks('main.js', staticImport)).toThrow('loads a chunk before')
  })
  it('fails an entry that never declares', () => {
    expect(() => assertDeclaredBeforeChunks('main.js', 'require("./main-b.js");')).toThrow('does not declare')
  })
})
