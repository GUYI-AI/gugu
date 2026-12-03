import { describe, expect, it } from 'vitest'
import { readFileLinkLines, withFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'

// A file a person sends with a session turn is a folder file the words link, one line each after them.
describe('folder file links after a turn\'s words', () => {
  const files = [{ itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'brief [v2].pdf' }, { itemId: 'b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11', name: 'shot.png' }]

  it('writes each file as a link line after the words and reads them back', () => {
    const text = withFileLinkLines('Read these', files)
    expect(text).toBe('Read these\n\n[brief &#91;v2&#93;.pdf](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)\n[shot.png](gugu-file://b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11)')
    expect(readFileLinkLines(text)).toEqual({ text: 'Read these', files })
  })

  it('files alone are the whole text; words alone have no files', () => {
    expect(readFileLinkLines(withFileLinkLines('', files))).toEqual({ text: '', files })
    expect(withFileLinkLines('Only words', [])).toBe('Only words')
    expect(readFileLinkLines('Only words')).toEqual({ text: 'Only words', files: [] })
  })

  it('a link inside the words stays in the words', () => {
    const text = 'See [this](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c) first\nthen answer'
    expect(readFileLinkLines(text)).toEqual({ text, files: [] })
  })
})
