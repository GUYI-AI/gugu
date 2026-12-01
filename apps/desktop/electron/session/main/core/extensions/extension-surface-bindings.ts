import { webContents } from 'electron';
import { workspaceSession } from '@shared/extensions/app-runtime-protocol';
import type { BridgeCaller, SurfaceBinding } from './extension-bridge-types';

export const extensionSurfaceBindings = new Map<number, SurfaceBinding>();

/** Native embedding uses only the host's live binding and host-measured surface bounds. */
export function extensionPagePresentation(caller: BridgeCaller) {
  const binding = bindings.get(caller.pageId);
  const contents = webContents.fromId(caller.pageId);
  if (caller.kind !== 'page' || !binding || caller.binding !== binding || !contents || contents.isDestroyed()
    || binding.extensionId !== caller.extensionId || !workspaceSession(binding) || binding.embedderId === null
    || !Number.isFinite(binding.metrics.x) || !Number.isFinite(binding.metrics.y)) throw new Error('The App has no current native task surface');
  const embedder = webContents.fromId(binding.embedderId);
  if (!embedder || embedder.isDestroyed()) throw new Error('The App host window closed');
  return { embedder, metrics: binding.metrics, scale: contents.getZoomFactor() / embedder.getZoomFactor() };
}
