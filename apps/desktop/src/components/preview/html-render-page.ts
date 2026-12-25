import { Capacitor } from '@capacitor/core';
import type { ServedPage } from '@gugu/session-chat-ui/markdown-figures';
import { platform } from '@/platform';
import { rpc } from '@/session/renderer/lib/ipc';

/**
 * Where an html-render page in a message is served, so it has an origin of its own (figures.ts `servePage`): the
 * desktop's `gugu-preview://<id>`, Android's `https://<id>.preview.gugu.invalid`. The web and iPhone have no such origin
 * to give (GUYI-AI/gugu-dev#2936): undefined, and their pages stay srcdoc.
 */
export function htmlRenderPageServer(): (() => ServedPage) | undefined {
  if (phonePreviewOrigins()) return phonePage;
  if (platform.kind === 'electron') return desktopPage;
  return undefined;
}

/** Whether this phone's WebView answers preview addresses: Android's does (GuguPreviewOrigins.java), an iPhone's does not. */
export const phonePreviewOrigins = () => platform.kind === 'capacitor' && Capacitor.isPluginAvailable('GuguPreviewOrigins');

function phonePage(): ServedPage {
  const served = import('./chat-folder-preview-registration').then((module) => module.phonePage());
  return {
    address: async (page) => (await served).address(page),
    release: () => void served.then((page) => page.release()),
  };
}

function desktopPage(): ServedPage {
  let created: Promise<{ url: string; previewId: string }> | undefined;
  let revision = 0;
  return {
    async address(page) {
      if (!created) {
        created = rpc.workspace.files.createPagePreview(page).then((result) => result.data);
        return `${(await created).url}?r=0`;
      }
      const { url, previewId } = await created;
      await rpc.workspace.files.setPreviewDocument(previewId, page);
      return `${url}?r=${++revision}`;
    },
    release() {
      void created?.then(({ previewId }) => rpc.workspace.files.releasePreview(previewId), () => undefined);
    },
  };
}
