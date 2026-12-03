import { markdownLiteral, readMarkdownLiteral } from '../markdownLiteral'
import { groupFileLink, parseGroupFileLink } from './guguLink'

/**
 * A folder file named in a person's words, one line each after them: `[name](gugu-file://<id>)`. This is how a file a
 * person attaches to a session turn (or quotes) reaches its agent: the file is in the DM's folder (or the chat's the
 * turn lands in) and the words carry its link, which `download_file` takes. Whoever draws the words draws these lines
 * as the files' cards (`readFileLinkLines`).
 */
export type LinkedFolderFile = { itemId: string; name: string }

export function fileLinkLine(file: LinkedFolderFile): string {
  return `[${markdownLiteral(file.name.replace(/[\r\n]+/g, ' '))}](${groupFileLink(file.itemId)})`
}

/** The words, then each file's line. */
export function withFileLinkLines(text: string, files: readonly LinkedFolderFile[]): string {
  return [text, files.map(fileLinkLine).join('\n')].filter(Boolean).join('\n\n')
}

const FILE_LINE = /^\[((?:\\.|[^\]\\])*)\]\((gugu-file:\/\/[^\s)]+)\)$/

/** The words without the file lines at their end, and those files in order. */
export function readFileLinkLines(text: string): { text: string; files: LinkedFolderFile[] } {
  const lines = text.split('\n')
  const files: LinkedFolderFile[] = []
  for (let line = lines.at(-1); line !== undefined; line = lines.at(-1)) {
    const match = FILE_LINE.exec(line.trim())
    const link = match ? parseGroupFileLink(match[2]!) : null
    if (!match || !link) break
    files.unshift({ itemId: link.itemId, name: readMarkdownLiteral(match[1]!) })
    lines.pop()
  }
  return files.length ? { text: lines.join('\n').trimEnd(), files } : { text, files }
}
