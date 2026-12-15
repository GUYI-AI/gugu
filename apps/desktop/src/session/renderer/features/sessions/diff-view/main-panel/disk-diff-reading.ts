import { useEffect } from 'react';
import { replica } from '@/lib/replica';
import { readDiskText, type DiskTextRead } from '@renderer/lib/text-model/disk-text-read';
import { modelRegistry } from '@renderer/lib/text-model/model-registry';
import { buildModelUri } from '@renderer/lib/text-model/model-uri';
import { isMissingFileError } from './missing-file-error';

export const diskDiffReading = replica<[string, string, string], DiskTextRead | null>({
  name: 'diskDiffText',
  scope: 'account',
  networkMode: 'always',
  fresh: Infinity,
  keep: 0,
  refreshJoinsRead: true,
  async read(_owner, projectId, workspaceId, path) {
    try {
      return await readDiskText(projectId, workspaceId, path);
    } catch (error) {
      // A disappeared file still has a valid empty side in the diff.
      if (isMissingFileError(error)) return null;
      throw error;
    }
  },
});

/** A subscription owns only its acquired editor-model references, never the replica's read. */
export function useDiskDiffModels(
  disk: boolean,
  projectId: string,
  workspaceId: string,
  root: string,
  path: string,
  language: string,
  read: DiskTextRead | null | undefined,
): void {
  useEffect(() => {
    if (!disk || read === undefined) return;
    let disposed = false;
    const acquired: string[] = [];
    const own = (uri: string) => {
      if (disposed) modelRegistry.unregisterModel(uri);
      else acquired.push(uri);
    };
    void (async () => {
      if (read !== null) {
        const uri = await modelRegistry.registerDiskFromRead(projectId, workspaceId, root, path, language, read);
        own(modelRegistry.toDiskUri(uri));
      }
      if (disposed) return;
      await modelRegistry.registerModel(projectId, workspaceId, root, path, language, 'buffer');
      own(buildModelUri(root, path));
    })().catch(() => {});
    return () => {
      disposed = true;
      for (const uri of acquired.reverse()) modelRegistry.unregisterModel(uri);
    };
  }, [disk, projectId, workspaceId, root, path, language, read]);
}
