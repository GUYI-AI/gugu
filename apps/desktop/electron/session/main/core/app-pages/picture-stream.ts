import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import type { ProjectionFrame } from '@shared/extensions/projection-protocol';
import { callWindow } from '../../../../foundation/server/window-calls';
import { screenOf } from '../../../../../shared/device-kind';
import { pictureEncoder, PICTURE_ENCODER_HTML, type EncodedPicture } from './picture-encoder-page';

/** One viewer's video on another computer, made from the stills of the page it watches. */
export interface PictureStream {
  encode(frame: Pick<ProjectionFrame, 'mime' | 'data'>): Promise<EncodedPicture>;
  close(): void;
}

/** A hidden window of this app, for a process that draws windows. */
async function windowEncoderPage() {
  const file = path.join(app.getPath('userData'), 'picture-encoder.html');
  await writeFile(file, PICTURE_ENCODER_HTML);
  // Its own partition: nothing this app does to the pages people browse reaches it.
  const window = new BrowserWindow({ show: false, webPreferences: { partition: 'gugu-picture-encoder', backgroundThrottling: false } });
  try { await window.loadFile(file); }
  catch (error) { window.destroy(); throw error; }
  return {
    evaluate: (expression: string) => window.webContents.executeJavaScript(expression),
    close: () => { if (!window.isDestroyed()) window.destroy(); },
  };
}

/** A page of this Gugu server's headless Chrome. */
async function serverEncoderPage() {
  const { accountSessionBrowser } = await import('../apps/session-app-page-host');
  return (await accountSessionBrowser()).documentPage('picture-encoder.html', PICTURE_ENCODER_HTML);
}

/** The encoder of a process that has a browser: this app's windows, or a server's Chrome. */
export const ownPictureEncoder = pictureEncoder(() => screenOf() === 'none' ? serverEncoderPage() : windowEncoderPage());

export function pictureStream(): PictureStream {
  const stream = randomUUID();
  // An account's process of this computer has no window of its own: this computer's window encodes for it.
  if (screenOf() === 'window') return {
    encode: ({ mime, data }) => callWindow('pictureEncoder', { stream, mime, data }) as Promise<EncodedPicture>,
    close: () => { void callWindow('pictureEncoder', { stream }).catch(() => {}); },
  };
  return {
    encode: ({ mime, data }) => ownPictureEncoder.encode(stream, mime, data),
    close: () => ownPictureEncoder.close(stream),
  };
}
