import { attachmentMimeTypeSchema, type PromptAttachment } from '@gugu/session-core/acp/client';
import { fileImageLinks } from '@gugu/session-core/acp/inline-file-images';
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines';
import { saveToFileStore } from '@gugu/core/local/files/fileSnapshots';
import { resolveGuguHome } from '@gugu/core/local/state/paths';
import { log } from '@main/lib/logger';
import { resolveAccountFile } from '../apps/account-token';
import { guguAgentUserIdForSession } from '../sessionpage/sessionpage-session-agent';

/** The folder files the words link to: pictures placed in them, then the file lines after them. */
export function linkedFileIds(text: string): string[] {
  return [...new Set([...fileImageLinks(text).map(link => link.itemId), ...readFileLinkLines(text).files.map(file => file.itemId)])];
}

/**
 * The pictures among those files, as images for the engine: every `gugu-file://` link the composer wrote for an
 * attached or placed file (`![Image 1](…)` in the words, `[name](…)` lines after them) whose file is a picture. Each is
 * read the way the agent would read it with download_file (as the session's agent, into the file store), and handed as
 * a local file naming its folder file, so the runtime puts it right after its link (`inline-images.ts`). The runtime
 * sends it only to an engine whose `initialize` says it takes images; any other engine keeps reading the link alone.
 *
 * The link is how the file reaches the agent; the picture rides beside it. A picture that cannot be read is logged and
 * left out: the words still carry its link.
 */
export async function linkedImageAttachments(sessionId: string, itemIds: readonly string[]): Promise<PromptAttachment[]> {
  const agent = await guguAgentUserIdForSession(sessionId, process.env);
  if (!agent) {
    log.warn('Linked pictures not attached: the session has no agent identity to read them as', { sessionId });
    return [];
  }
  const images: PromptAttachment[] = [];
  for (const itemId of itemIds) {
    try {
      const resolved = await resolveAccountFile({ id: itemId }, agent);
      if (!resolved || resolved.status !== 'ready') throw new Error(`file is ${resolved?.status ?? 'not readable'}`);
      try {
        const mimeType = attachmentMimeTypeSchema.safeParse(resolved.revision.content_type);
        if (!mimeType.success) continue;
        const saved = await saveToFileStore(resolved, resolveGuguHome(process.env), resolved.revision.file_name);
        images.push({ type: 'local-file', originalPath: saved.file_path, mimeType: mimeType.data, name: saved.file_name, fileItemId: itemId });
      } finally { await resolved.dispose(); }
    } catch (error) {
      log.warn('Linked picture not attached; its link stays in the words', { sessionId, itemId, error: String(error) });
    }
  }
  return images;
}
