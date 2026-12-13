import { describe, expect, it } from 'vitest'
import { workspaceTextKind, workspaceUploadKind } from '@gugu/core/shared/workspaceUpload.mjs'

const ascii = (text: string) => new TextEncoder().encode(text)

describe('workspaceUploadKind', () => {
  it('stores a file whose name has no text suffix, even when its bytes read as text', () => {
    // A browser declares an .rtf as text/rtf; the server refuses a document named without a text suffix.
    expect(workspaceUploadKind('report.rtf', ascii('{\\rtf1\\ansi version one}'))).toEqual({ kind: 'file', why: 'not a recognized text file type' })
    expect(workspaceUploadKind('Plan', ascii('v1'))).toMatchObject({ kind: 'file' })
  })

  it('makes a document of a text suffix with UTF-8 bytes', () => {
    expect(workspaceUploadKind('notes.md', ascii('# hi'))).toEqual({ kind: 'document', contentType: 'text/markdown', text: '# hi' })
    expect(workspaceUploadKind('notes.md', new Uint8Array([0xe9]))).toMatchObject({ kind: 'file', why: 'not valid UTF-8 text' })
  })
})

describe('workspaceTextKind', () => {
  it('takes a working copy type for a name the suffix table does not know', () => {
    expect(workspaceTextKind('Makefile', 'text/plain', ascii('all:'))).toEqual({ kind: 'document', contentType: 'text/plain', text: 'all:' })
  })
})
