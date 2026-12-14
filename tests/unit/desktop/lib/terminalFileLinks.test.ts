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

it('uses terminal columns for file links after a wide cell', () => {
  const text = '中 src/a.ts'
  const cells = ['中', '', ...text.slice(1)]
  const row = {
    isWrapped: false,
    translateToString: () => text,
    length: cells.length,
    getCell: (i: number) => ({
      getWidth: () => [2, 0][i] ?? 1,
      getChars: () => cells[i]!,
    }),
  }
  const buffer = { getLine: (i: number) => i === 0 ? row : undefined }
  const at = (x: number) => getTerminalLinkAtBufferCell(buffer, 1, x)
  expect(at(3)).toBe(null)
  expect(at(4)).toBe('src/a.ts')
  expect(at(11)).toBe('src/a.ts')
  expect(at(12)).toBe(null)
})
