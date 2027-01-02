import { screenOf } from '../../../../../shared/device-kind';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { createPictureSender, type PictureSenderPage } from './picture-sender';

/** Where this process's sender page is: the window's, the server's own headless browser, or a hidden window here. */
async function openPictureSenderPage(): Promise<PictureSenderPage> {
  const ask = windowAsker('pictureSender');
  if (ask) {
    return { run: run => ask({ run }), close: () => { void ask({ close: true }).catch(() => {}); } };
  }
  if (screenOf() === 'none') {
    const { accountSessionBrowser } = await import('../apps/session-app-page-host');
    return (await accountSessionBrowser()).blankPage();
  }
  return (await import('./picture-sender-window')).hiddenPictureSenderPage();
}

export const pictureSender = createPictureSender(openPictureSenderPage);
