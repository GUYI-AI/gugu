/**
 * The picture sender's page on a computer with a screen: a hidden window (@@@picture-video). An account in its own
 * process opens no window, so it asks the window of this computer to keep one for it and run the sender's calls there.
 */
import { BrowserWindow } from 'electron';
import type { PictureSenderPage } from './picture-sender';

export async function hiddenPictureSenderPage(): Promise<PictureSenderPage> {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
  try { await window.loadURL('about:blank'); }
  catch (error) { window.destroy(); throw error; }
  return {
    run: async expression => window.webContents.executeJavaScript(expression),
    close: () => { if (!window.isDestroyed()) window.destroy(); },
  };
}

export type PictureSenderAsk = { run: string } | { close: true };

/** The window's end: one page for each account that asks. */
export function createPictureSenderAnswer(open: () => Promise<PictureSenderPage>) {
  const pages = new Map<string, Promise<PictureSenderPage>>();
  const gone = (account: string) => {
    const page = pages.get(account);
    pages.delete(account);
    void page?.then(opened => opened.close(), () => {});
  };
  return {
    gone,
    async answer(ask: PictureSenderAsk, account: string): Promise<unknown> {
      if ('close' in ask) return gone(account);
      let page = pages.get(account);
      if (!page) {
        page = open();
        pages.set(account, page);
        void page.catch(() => pages.delete(account));
      }
      return (await page).run(ask.run);
    },
  };
}

export const pictureSenderAnswer = createPictureSenderAnswer(hiddenPictureSenderPage);
