import { useMemo } from 'react';
import { notify } from '@/lib/notices';
import { messageForUser } from '@/lib/userFacingError';
import { rendererLogger } from '@/lib/log';
import { replica, useReplica } from '@/lib/replica';
import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels';
import { platform } from '@/platform';
import { rpc } from '@renderer/lib/ipc';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { fileBaseName } from '@renderer/features/sessions/stores/workspace-path';

/**
 * @@@file-openers - 「打开方式 ›」, one list wherever a file is named: a message's path link, a chat's attachment, a task's
 * file tab. Its rows are main's (`app.fileOpeners`: the programs the system offers for the file's type, then the file
 * manager), and a row hands the file over (`openFileWith`). A file of this computer goes as it is; a chat file goes as
 * the person's own copy in `<Downloads>/咕咕/<chat>/` (main's `openWith`), ❌ the file cache, whose bytes are shared.
 */
const log = rendererLogger('gugu-session');
/** The file manager's row (main's `FILE_MANAGER`); `default`: no row, what a click hands a file no page draws to. */
export const FILE_MANAGER = 'finder';
export const DEFAULT_PROGRAM = 'default';

/** A file to hand over: one of this computer (`workspace`: the working copy it is in), or a chat's (`folder`: its chat's name). */
export type OpenTarget =
  | { path: string; workspace?: { projectId: string; workspaceId: string } }
  | { attachment: AttachmentSource; name: string; folder?: string | null };

export type OpenWithRow = { key: string; label: string; program?: string; open: () => void };

/** The system answers by the file's type: a chat file is asked by its name, before its copy exists. */
const openersModel = replica({
  name: 'fileOpeners',
  scope: 'device',
  read: (_owner, file: string) => rpc.app.fileOpeners(file.startsWith('name:') ? { name: file.slice(5) } : { path: file }),
  fresh: 5 * 60 * 1000,
});

const nameOf = (target: OpenTarget) => ('path' in target ? fileBaseName(target.path) : target.name);

/** A file to the row picked; a failure is a notice the person sees, ❌ swallowed. */
export async function openFileWith(target: OpenTarget, opener: string): Promise<void> {
  try {
    if ('attachment' in target) {
      const { openAttachmentWith } = await import('@/lib/attachmentBytes');
      await openAttachmentWith(target.attachment, target.name, target.folder, opener);
      return;
    }
    const result = await rpc.app.openFile({ path: target.path, with: opener, ...(target.workspace ? { workspace: target.workspace } : {}) });
    if (!result.success) throw new Error(result.error);
  } catch (error) {
    log.error({ err: error, opener }, 'file hand-off failed');
    const title = opener === FILE_MANAGER ? translateSessionMessage('fileTree.showFailed') : translateSessionMessage('sessionError.openFileFailed', { path: nameOf(target) });
    notify({ title, description: messageForUser(error), tier: 'error' });
  }
}

/** The rows of 「打开方式 ›」 for `target` (null: none, a file not on this computer). The file manager's row is last. */
export function useOpenWith(target: OpenTarget | null): OpenWithRow[] {
  // A computer's programs: the phone and the web hand a file to the platform's own sheet (`openFileHandle`).
  const key = target && platform.kind === 'electron' ? ('path' in target ? target.path : `name:${target.name}`) : null;
  const openers = useReplica(openersModel, key ? [key] : null);
  return useMemo(() => {
    if (!target || openers.state !== 'value') return [];
    return openers.value.map(({ id, label }) => ({
      key: id,
      label,
      program: id === FILE_MANAGER ? FILE_MANAGER : undefined,
      open: () => void openFileWith(target, id),
    }));
  }, [key, openers]);
}
