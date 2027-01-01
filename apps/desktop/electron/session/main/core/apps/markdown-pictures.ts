import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs';
import { markdownSiblingPath } from '@shared/extensions/markdown-sibling';
import type { DesktopFilePage } from './app-files';
import type { WorkspaceFileRef } from '@shared/extensions/app-runtime-protocol';

/** The pictures in the Files preview's last read of this document. Parse only on the first picture request. */
const previews = new Map<number, { document: string; workspace: string; pictures: () => Promise<Set<string>> }>();

export function forgetMarkdownPictures(pageId: number): void {
  previews.delete(pageId);
}

export function rememberMarkdownPictures(page: DesktopFilePage, document: string, workspace: string, text: string): void {
  if (!/\.(md|markdown)$/i.test(document)) return;
  // Match the Files preview (LONG_TEXT and firstBytes), without keeping a large file alive for a small preview.
  const limit = 256 * 1024;
  if (Buffer.byteLength(text) > limit) {
    const prefix = Buffer.alloc(limit);
    const written = prefix.write(text);
    const end = prefix.lastIndexOf(10, written);
    text = prefix.toString('utf8', 0, end > 0 ? end : written);
  }
  if (!text.includes('![')) return;
  let pending: Promise<Set<string>> | undefined;
  previews.set(page.pageId, { document, workspace, pictures: () => pending ??= imagePaths(document, text) });
}

async function imagePaths(document: string, text: string): Promise<Set<string>> {
  const { parseMarkdown, normalizeMarkdownSource } = await import('@gugu/session-shared/markdown/dialect');
  const tree = parseMarkdown(normalizeMarkdownSource(text));
  const definitions = new Map<string, string>();
  const images = new Set<string>();
  const add = (url: string) => {
    const file = markdownSiblingPath(document, url);
    if (file && isRenderableImage(file, null)) images.add(file);
  };
  const references = new Set<string>();
  const visit = (node: typeof tree.children[number]) => {
    if (node.type === 'image') add(node.url);
    else if (node.type === 'imageReference') references.add(node.identifier);
    else if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    else if ('children' in node) node.children.forEach(visit);
  };
  tree.children.forEach(visit);
  for (const id of references) add(definitions.get(id) ?? '');
  return images;
}

export async function previewPicture(page: DesktopFilePage, ref: WorkspaceFileRef): Promise<{ directory: string; file: string } | null> {
  const name = 'id' in ref ? ref.id : ref.name;
  if (!path.isAbsolute(name) || page.extensionId !== 'workspace' || !page.personOpened || page.asAgent) return null;
  const preview = previews.get(page.pageId);
  if (!preview || name === preview.document || preview.workspace !== ref.workspace || page.handed?.id !== preview.document
    || !('workspace' in page.handed) || page.handed.workspace !== preview.workspace) return null;
  if (!(await preview.pictures()).has(name)) return null;
  const file = await realpath(name);
  if (previews.get(page.pageId) !== preview || !isRenderableImage(file, null)) return null;
  return { directory: path.dirname(preview.document), file };
}
