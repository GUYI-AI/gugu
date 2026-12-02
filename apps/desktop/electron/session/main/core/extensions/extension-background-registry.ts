import type { ExtensionHostEvent } from '@shared/extensions/bridge-protocol';

/** The running background of each extension, one per extension id; extension-background.ts starts and stops them. */
export interface BackgroundRuntime {
  id: number;
  isDestroyed(): boolean;
  send(event: ExtensionHostEvent): void;
  destroy(): void;
}
export const backgrounds = new Map<string, BackgroundRuntime>();

/** 这个扩展现在有没有后台在跑 —— 判据给测试和设置页读,❌ 别在别处另存一份状态。 */
export function extensionBackgroundWebContentsId(extensionId: string): number | null {
  const win = backgrounds.get(extensionId);
  if (!win || win.isDestroyed()) return null;
  return win.id;
}

/** Events use the same background lifecycle on both hosts; no Electron webContents exists on a server. */
export function postExtensionBackground(id: number, event: ExtensionHostEvent): boolean {
  const runtime = [...backgrounds.values()].find((candidate) => candidate.id === id && !candidate.isDestroyed());
  if (!runtime) return false;
  runtime.send(event);
  return true;
}

/** Every background running now, `[extensionId, webContentsId]` — for an event each one hears as its own (agentsChanged). */
export function runningExtensionBackgrounds(): [string, number][] {
  return [...backgrounds.keys()].flatMap((extensionId) => {
    const id = extensionBackgroundWebContentsId(extensionId);
    return id === null ? [] : [[extensionId, id] as [string, number]];
  });
}
