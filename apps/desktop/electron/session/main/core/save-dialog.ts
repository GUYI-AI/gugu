import { BrowserWindow, dialog, type SaveDialogOptions, type WebContents } from 'electron';
import { dialogWindowFor } from '@main/app/window';
import { defaultDownloadPath } from '@main/core/download-path';

/**
 * Where the person wants a file, asked in this computer's save dialog, which opens in Downloads as a browser's does;
 * `null` = they cancelled. Whoever holds the content writes it, here or in another process of this computer.
 */
export async function askSaveTarget(owner: WebContents | null, name: string, more: Pick<SaveDialogOptions, 'title' | 'filters'> = {}): Promise<string | null> {
  const window = dialogWindowFor(owner ? BrowserWindow.fromWebContents(owner) : null);
  const options = { ...more, defaultPath: defaultDownloadPath(name) };
  const target = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  return target.canceled || !target.filePath ? null : target.filePath;
}
