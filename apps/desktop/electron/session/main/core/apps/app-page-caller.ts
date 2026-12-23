import type { AppFileRef } from '@shared/extensions/app-runtime-protocol';
import type { SurfaceBinding } from '../app-pages/bindings';
import type { BridgeCaller } from './app-bridge-types';
import { hearOn } from './app-surface-events';

/** The agent a page is worked as (a bare uuid; the operator names it `user:<uuid>`), or null when the person works it. */
export const agentOf = (binding: Pick<SurfaceBinding, 'operator'>): string | null => binding.operator.kind === 'agent' ? binding.operator.id.replace(/^user:/, '') : null;

export function pageCaller(binding: SurfaceBinding, webContentsId: number, gesture: boolean, drawnIn?: BridgeCaller['drawnIn']): BridgeCaller {
  const filePage = () => ({
    takeOpening: () => {
      const opening = binding.opening;
      delete binding.opening;
      return opening;
    },
    pageId: webContentsId,
    embedderId: binding.embedderId,
    extensionId: binding.extensionId,
    handed: handedFileOf(binding),
    ...(binding.personOpened ? { personOpened: true as const } : {}),
    boundChat: binding.resourceChat,
    ...(agentOf(binding) ? { asAgent: agentOf(binding)! } : {}),
  });
  return {
    extensionId: binding.extensionId,
    kind: 'page',
    ...(drawnIn ? { drawnIn } : {}),
    binding,
    pageId: webContentsId,
    // Owner 10-14: a chat's files are opened, written and listed as whoever works the page — an agent through its own
    // door (`*_as`: its membership, its name on what it makes, its presence), as a program's call for an agent is.
    filePage,
    resourcePage: filePage,
    hear: hearOn(webContentsId),
    gesture,
  };
}


/** The file this page was opened for (`ctx.file`), named where it lives. */
export function handedFileOf(binding: SurfaceBinding): (AppFileRef & { id: string }) | null {
  if (binding.resourceChat && binding.itemId) return { chat: binding.resourceChat, id: binding.itemId };
  if (binding.workspace && binding.filePath) return { workspace: binding.workspace, id: binding.filePath };
  return null;
}
