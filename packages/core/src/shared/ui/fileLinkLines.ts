import { markdownLiteral, readMarkdownLiteral } from '../markdownLiteral.ts'
import { groupFileLink, parseGroupFileLink } from './guguLink.ts'

/**
 * A folder file named in a person's words, one line each after them: `[name](gugu-file://<id>)`. This is how a file a
 * person attaches to a session turn (or quotes) reaches its agent: the file is in the DM's folder (or the chat's the
 * turn lands in) and the words carry its link, which `download_file` takes. Whoever draws the words draws these lines
 * as the files' cards (`readFileLinkLines`).
 */
export type LinkedFolderFile = { itemId: string; name: string }
/** A file line with no file (`itemId: null`, written `[name]()`): one that did not come along when the words were forwarded. */
export type FileLinkLine = LinkedFolderFile | { itemId: null; name: string }

export function fileLinkLine(file: FileLinkLine): string {
  return `[${markdownLiteral(file.name.replace(/[\r\n]+/g, ' '))}](${file.itemId === null ? '' : groupFileLink(file.itemId)})`
}

/** The words, then each file's line. */
export function withFileLinkLines(text: string, files: readonly FileLinkLine[]): string {
  return [text, files.map(fileLinkLine).join('\n')].filter(Boolean).join('\n\n')
}

const FILE_LINE = /^\[((?:\\.|[^\]\\])*)\]\((gugu-file:\/\/[^\s)]+)?\)$/

/** The words without the file lines at their end; those files in order, and every line in order (`lines`, with the ones that have no file). */
export function readFileLinkLines(text: string): { text: string; files: LinkedFolderFile[]; lines: FileLinkLine[] } {
  const rest = text.split('\n')
  const lines: FileLinkLine[] = []
  for (let line = rest.at(-1); line !== undefined; line = rest.at(-1)) {
    const match = FILE_LINE.exec(line.trim())
    const link = match?.[2] === undefined ? null : parseGroupFileLink(match[2])
    if (!match || (match[2] !== undefined && !link)) break
    lines.unshift({ itemId: link?.itemId ?? null, name: readMarkdownLiteral(match[1]!) })
    rest.pop()
  }
  const files = lines.filter((line): line is LinkedFolderFile => line.itemId !== null)
  return lines.length ? { text: rest.join('\n').trimEnd(), files, lines } : { text, files, lines }
}

export type StoredPictureSize = { width: number; height: number };
/**
 * A user message's `_meta` key: the size of each folder picture its words link, by item id, as the sender measured it
 * (`PromptInput.pictureSizes`, kept in the host's prompt receipt) or as an older record listed it beside the words.
 * Display only: the file itself is identified by its link in the words. Readers draw from it first (`createTranscript`).
 */
export const STORED_PICTURE_SIZES = 'guguFilePictureSizes';
export function isStoredPictureSize(value: unknown): value is StoredPictureSize {
  if (!value || typeof value !== 'object') return false;
  const size = value as Partial<StoredPictureSize>;
  return typeof size.width === 'number' && Number.isFinite(size.width) && size.width > 0
    && typeof size.height === 'number' && Number.isFinite(size.height) && size.height > 0;
}
type StoredTurnFile = { itemId: string; name: string; imageDimensions?: StoredPictureSize };

/**
 * @@@record-format-upgrade - A record written before files were linked in the words (2026-12-03) keeps the files a person
 * sent with a turn beside them, `files: [{ itemId, name, … }]` (every entry names its folder file: the field was only
 * ever written with one). Records stay on disk for as long as their session does, so this does not age out: each reader
 * of a stored record (transcript turns, a host's prompt receipts, queued and outbox inputs, a session's first turns)
 * passes it through here and gets what a record written today holds — the words with each file's link line after them,
 * and no `files`. A file whose link the words already hold (a picture placed in them) is not linked again. The record's
 * own echo of a sent file (`attachments`: the copy the agent was sent, named as the file) is that file, now drawn from
 * its link, so it goes: the file is never drawn twice.
 */
export function upgradeStoredTurnFiles<T extends { text: string }>(record: T, rememberSize?: (itemId: string, size: StoredPictureSize) => void): T {
  if (!('files' in record)) return record;
  const { files, ...rest } = record as T & { files?: unknown };
  const stored = Array.isArray(files) ? files.filter((file): file is StoredTurnFile =>
    typeof file?.itemId === 'string' && file.itemId !== '' && typeof file.name === 'string') : [];
  if (rememberSize) for (const file of stored) {
    const size = file.imageDimensions;
    if (isStoredPictureSize(size)) rememberSize(file.itemId, size);
  }
  const text = withFileLinkLines(rest.text, stored.filter(file => !rest.text.includes(groupFileLink(file.itemId))));
  const echoes = (rest as { attachments?: unknown }).attachments;
  if (!Array.isArray(echoes) || !stored.length) return { ...rest, text } as unknown as T;
  const unpaired = stored.map(file => file.name);
  const attachments = echoes.filter((echo: { name?: unknown }) => {
    const at = typeof echo?.name === 'string' ? unpaired.indexOf(echo.name) : -1;
    if (at >= 0) unpaired.splice(at, 1);
    return at < 0;
  });
  const { attachments: _echoes, ...upgraded } = { ...rest, text } as Record<string, unknown>;
  return (attachments.length ? { ...upgraded, attachments } : upgraded) as unknown as T;
}
