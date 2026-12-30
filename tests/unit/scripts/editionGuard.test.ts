import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DEFAULT_EDITION_DIR, editionImportViolations, PERSONAL_EDITION_DIR } from '../../../scripts/edition/edition.mjs'

const dir = mkdtempSync(join(tmpdir(), 'gugu-edition-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the edition import guard', () => {
  it('holds for the editions in this repository', () => {
    expect(editionImportViolations(PERSONAL_EDITION_DIR)).toEqual([])
    expect(editionImportViolations(DEFAULT_EDITION_DIR)).toEqual([])
  })

  it('lets an edition reach the product only through edition-api', () => {
    mkdirSync(join(dir, 'tests'))
    writeFileSync(join(dir, 'ok.ts'), [
      "import { a } from '@gugu/edition-api'",
      "import type { B } from '@gugu/edition-api/contract/shared'",
      "import { c } from './own'",
      "import react from 'react'",
      "import x from '@base-ui/react/button'",
    ].join('\n'))
    writeFileSync(join(dir, 'bad.ts'), [
      "import a from '@/lib/replica'",
      "import type { B } from '@gugu/core'",
      "export * from '@shared/core/search'",
      "const c = import('../outside')",
    ].join('\n'))
    writeFileSync(join(dir, 'bad.css'), "@reference '@/styles/tokens.css';")
    writeFileSync(join(dir, 'tests', 'mocks.ts'), "import a from '@/lib/replica'")
    expect(editionImportViolations(dir).sort()).toEqual([
      'bad.css: @/styles/tokens.css',
      'bad.ts: ../outside',
      'bad.ts: @/lib/replica',
      'bad.ts: @gugu/core',
      'bad.ts: @shared/core/search',
    ])
  })
})
