import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSharedUserDataPointer, writeSharedUserDataPointer } from '../../../../apps/desktop/electron/foundation/shared-user-data'

describe('shared userData pointer', () => {
  let home: string
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'gugu-pointer-'))
    vi.spyOn(os, 'homedir').mockReturnValue(home)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    rmSync(home, { recursive: true, force: true })
  })

  it('keeps a build of another tier from redirecting the installed app', () => {
    for (const tier of ['production', 'beta']) {
      vi.stubGlobal('__GUGU_TIER__', tier)
      writeSharedUserDataPointer(`/data/${tier}`)
      expect(readSharedUserDataPointer()).toBe(path.resolve(`/data/${tier}`))
    }
    vi.stubGlobal('__GUGU_TIER__', 'acceptance-local')
    writeSharedUserDataPointer('/data/acceptance')
    expect(readSharedUserDataPointer()).toBe(path.resolve('/data/acceptance'))
    vi.stubGlobal('__GUGU_TIER__', 'production')
    expect(readSharedUserDataPointer()).toBe(path.resolve('/data/beta'))
  })
})
