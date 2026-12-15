import { previewAssetChannel } from '@/session/shared/core/fs/fsEvents';
import { events, rpc } from '@/session/renderer/lib/ipc';
import type { HtmlPreviewRegistration } from './HtmlPreviewFrame';
import { previewDocumentHtml } from '@/session/shared/preview/preview-link-script';
import { platform } from '@/platform';

/** 平台只决定如何供给正文。调用方可提供文件登记,默认是没有目录权限的群正文。 */
export async function registerHtmlPreview(
  html: string,
  register: (html: string) => Promise<{ success: true; data: { url: string; previewId: string } } | { success: false; error: { message?: string } | object }> = (content) => rpc.workspace.files.createDocumentPreview(content),
  watchAsset?: (path: string) => () => void,
): Promise<HtmlPreviewRegistration> {
  if (platform.kind !== 'electron') {
    // 网页/手机只供正文(没有目录资源),放进 srcdoc。❌ Blob URL:opaque 沙箱里的 Blob 文档拒绝一切片段导航,
    // 页内 `#id` 的 `:target`、`hashchange` 永远看不见(#1863)。地址只是这一版正文的名字;留最近两版,
    // 新的一版加载完之前旧的一版还画着。
    const pages = new Map<string, string>();
    let revision = 0;
    const page = (content: string) => {
      const url = `srcdoc:${revision++}`;
      pages.set(url, previewDocumentHtml(content, true));
      for (const key of [...pages.keys()].slice(0, -2)) pages.delete(key);
      return url;
    };
    return { ok: true, url: page(html), document: (url) => pages.get(url), update: async (content) => page(content), release: () => pages.clear() };
  }
  const result = await register(html);
  if (!result.success) {
    const message = 'message' in result.error && typeof result.error.message === 'string' ? result.error.message : 'Preview unavailable';
    return { ok: false, message };
  }
  const { url, previewId } = result.data;
  const assets = new Map<string, () => void>();
  const clear = () => { for (const stop of assets.values()) stop(); assets.clear(); };
  const off = watchAsset && events.on(previewAssetChannel, path => {
    if (!assets.has(path)) assets.set(path, watchAsset(path));
  }, previewId);
  let revision = 0;
  return {
    ok: true,
    url: `${url}?r=0`,
    assetsChanged: async (paths) => {
      const result = await rpc.workspace.files.previewAssetsChanged(previewId, paths);
      if (!result.success) throw new Error('Could not check preview dependencies');
      return result.data;
    },
    update: async (html) => {
      await rpc.workspace.files.setPreviewDocument(previewId, html);
      clear();
      return `${url}?r=${++revision}`;
    },
    release: () => { off?.(); clear(); void rpc.workspace.files.releasePreview(previewId); },
  };
}
