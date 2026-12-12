import { describe, expect, it } from 'vitest'
import { readFileLinkLines, upgradeStoredTurnFiles, withFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'

// A file a person sends with a session turn is a folder file the words link, one line each after them.
describe('folder file links after a turn\'s words', () => {
  const files = [{ itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'brief [v2].pdf' }, { itemId: 'b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11', name: 'shot.png' }]

  it('writes each file as a link line after the words and reads them back', () => {
    const text = withFileLinkLines('Read these', files)
    expect(text).toBe('Read these\n\n[brief &#91;v2&#93;.pdf](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)\n[shot.png](gugu-file://b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11)')
    expect(readFileLinkLines(text)).toEqual({ text: 'Read these', files, lines: files })
  })

  it('files alone are the whole text; words alone have no files', () => {
    expect(readFileLinkLines(withFileLinkLines('', files))).toEqual({ text: '', files, lines: files })
    expect(withFileLinkLines('Only words', [])).toBe('Only words')
    expect(readFileLinkLines('Only words')).toEqual({ text: 'Only words', files: [], lines: [] })
  })

  it('a link inside the words stays in the words', () => {
    const text = 'See [this](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c) first\nthen answer'
    expect(readFileLinkLines(text)).toEqual({ text, files: [], lines: [] })
  })

  it('a line with no file (one that did not come along) keeps its place among the lines, and is no file', () => {
    const lines = [files[0]!, { itemId: null, name: 'gone.png' }, files[1]!]
    const text = withFileLinkLines('Read these', lines)
    expect(text).toBe('Read these\n\n[brief &#91;v2&#93;.pdf](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)\n[gone.png]()\n[shot.png](gugu-file://b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11)')
    expect(readFileLinkLines(text)).toEqual({ text: 'Read these', files, lines })
  })
})

// A record stored before files were linked in the words reads as one written today.
describe('a stored turn\'s files beside its words', () => {
  const brief = { itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'brief.txt', mimeType: 'text/plain', sizeBytes: 3, promptText: '[附件] brief.txt' }
  const shot = { itemId: 'b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11', name: 'shot.png', mimeType: 'image/png', sizeBytes: 4, imageDimensions: { width: 4, height: 2 } }

  it('become link lines after the words, and the record keeps no files', () => {
    const upgraded = upgradeStoredTurnFiles({ kind: 'message', role: 'user', text: 'Read this', files: [brief, shot] })
    expect(upgraded).toEqual({ kind: 'message', role: 'user', text: withFileLinkLines('Read this', [brief, shot].map(({ itemId, name }) => ({ itemId, name }))) })
    expect(readFileLinkLines(upgraded.text).files.map(file => file.name)).toEqual(['brief.txt', 'shot.png'])
  })

  it('a picture already placed in the words is not linked again, and the record\'s echo of a sent file goes', () => {
    const text = `Look ![Image 1](gugu-file://${shot.itemId}) here`
    const echo = { id: 'acp-0', name: 'shot.png', mimeType: 'image/png' }, pasted = { id: 'acp-1', name: 'other.png', mimeType: 'image/png' }
    expect(upgradeStoredTurnFiles({ text, files: [shot, brief], attachments: [echo, pasted] }))
      .toEqual({ text: withFileLinkLines(text, [{ itemId: brief.itemId, name: brief.name }]), attachments: [pasted] })
    expect(upgradeStoredTurnFiles({ text, files: [shot], attachments: [echo] })).toEqual({ text })
  })

  it('a record without files is returned as it is', () => {
    const record = { text: 'plain', attachments: [{ id: 'acp-0', name: 'shot.png' }] }
    expect(upgradeStoredTurnFiles(record)).toBe(record)
  })
})
