import { parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';

export type SessionAppPageFileRef = { file: string };
/** `updatedAt`: the stamp of the content read, as the file's entry says it. */
export type SessionAppPageFilePayload = { name: string; mimeType: string; bytes: ArrayBuffer; updatedAt: string };
export const SESSION_APP_PAGE_FILE_COUNT_MAX = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = () => Object.assign(new Error('Give at most eight file-card references ({ file }); local paths are unavailable'), { code: 'invalid' });
// One list entry as the App gave it: any value at all; an object's fields read as unknown until the checks below.
type UncheckedFileRef = { file?: unknown } | string | number | bigint | boolean | symbol | null | undefined;

/** File cards only, never paths, workspace references or an App-selected actor. A card is its file as it is now. */
export function sessionAppPageFileRefs(value: unknown): { itemId: string }[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > SESSION_APP_PAGE_FILE_COUNT_MAX) throw invalid();
  const seen = new Set<string>();
  return value.map((ref: UncheckedFileRef) => {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref) || !Object.hasOwn(ref, 'file') || typeof ref.file !== 'string'
      || Object.keys(ref).some(key => key !== 'file')) throw invalid();
    const itemId = parseGroupFileLink(ref.file)?.itemId ?? (UUID.test(ref.file) ? ref.file : undefined);
    if (!itemId) throw invalid();
    if (seen.has(itemId.toLowerCase())) throw invalid();
    seen.add(itemId.toLowerCase());
    return { itemId };
  });
}
