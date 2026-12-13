import { expect, it } from 'vitest'
import { getTerminalLinkAtBufferCell } from '../../../../apps/desktop/src/session/renderer/lib/pty/terminal-context-link'

function link(lines: string[], row: number, wrapped = false) {
  const rows = lines.map((text, i) => ({ isWrapped: wrapped && i > 0, translateToString: () => text }))
  return getTerminalLinkAtBufferCell({ getLine: (i) => rows[i] }, row, 3)
}

it('keeps consecutive terminal paths independent across hard line breaks', () => {
  const files = ['src/a.ts', 'src/b.ts', 'tests/c.ts']
  files.forEach((file, i) => expect(link(files, i + 1)).toBe(file))
  expect(link(['src/', '  main.ts'], 2)).toBe('src/main.ts')
  expect(link(['src/a.ts', 'x/b.ts'], 2, true)).toBe('src/a.tsx/b.ts')
})
