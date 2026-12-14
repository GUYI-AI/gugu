/**
 * Serialize a TipTap/ProseMirror document to plain text.
 *
 * Rules:
 *  - `mention` node   → `@[name](target)` for file mentions (angle-bracket
 *     dest for paths with spaces); `@label` for other kinds.
 *  - `slashCommand` node → its `token` attr verbatim (the host computed it;
 *     `/name` fallback only for nodes that carry no token)
 *  - `hardBreak` node → `\n`
 *  - paragraph boundary → `\n` between paragraphs (but NOT trailing)
 *  - all other inline nodes / marks → plain text content
 */

import { stringifyMention } from '@gugu/session-shared/markdown';
import { fallbackToken } from './command-token';
import type { MentionKind } from '@gugu/session-shared/markdown';
import type { Node } from '@tiptap/pm/model';
import { markdownMentionReferences } from '@gugu/session-shared/markdown/dialect';
import type { DraftLinkName, LinkPillKind } from './link-resolver';
import type { ContextMentionProvider, MentionItem, MentionRole } from './types';

/** A `mention` node's attrs (`extensions/mention.ts` addAttributes; written by `mentionInsertContent`). */
export interface MentionAttrs {
  id: string | null;
  label: string | null;
  name: string | null;
  kind: string | null;
  role: MentionRole | null;
  engine: string | null;
  title: string | null;
  pending: boolean;
  annotation: string | null;
  linkSource: string | null;
  linkMark: LinkPillKind | null;
}

/** A `slashCommand` node's attrs (`extensions/slash-command.ts` addAttributes). */
interface SlashCommandAttrs {
  id: string | null;
  name: string | null;
  token: string | null;
  kind: 'prompt' | null;
}

/** An `inlineImage` node's attrs (`extensions/inline-image.ts`); every insert sets `id`. */
export interface InlineImageAttrs {
  id: string;
  src: string | null;
  name: string | null;
}

/** The initial empty textblock; blank lines and hard breaks are already user input. */
export function isEmptyPromptDocument(doc: Node): boolean {
  return doc.childCount === 1 && doc.firstChild?.isTextblock === true && doc.firstChild.content.size === 0;
}

export function mentionInsertContent(item: MentionItem) {
  return [{ type: 'mention', attrs: {
    id: item.id, label: item.label, name: item.name ?? null, kind: item.kind,
    role: item.role ?? null, engine: item.engine ?? null,
    title: item.role === 'agent' || item.kind === 'file' ? item.description ?? null : null,
    pending: item.pending ?? false, annotation: item.annotation ?? null,
  } }, { type: 'text', text: ' ' }];
}

/** A host can echo identical draft text, but it can also be asking to update a regular @ mention's metadata. */
export function retainDraftLinkNames(current: Node, next: Node): boolean {
  const mentions = (doc: Node) => {
    const ordinary: Node[] = [];
    let namedLinks = false;
    doc.descendants((node) => {
      if (node.type.name !== 'mention') return;
      if (typeof (node.attrs as MentionAttrs).linkSource === 'string') namedLinks = true;
      else ordinary.push(node);
    });
    return { ordinary, namedLinks };
  };
  const a = mentions(current);
  if (!a.namedLinks) return false;
  const b = mentions(next);
  return a.ordinary.length === b.ordinary.length && a.ordinary.every((node, i) => node.eq(b.ordinary[i]!));
}

/** An inline link that sends and copies the exact link source, without sending its resolved display name. */
export function linkMentionAttrs(href: string, { name, mark, title }: DraftLinkName, linkSource: string) {
  return { id: href, label: href, name, kind: 'link', linkMark: mark, title, linkSource };
}

export function mentionText(attrs: MentionAttrs): string {
  return attrs.linkSource ?? serializeMentionLabel(attrs.label ?? attrs.id ?? '', attrs.kind, attrs.name);
}

/** An inline image in the text: the host's attachment id, at the picture's place (`extensions/inline-image.ts`). */
export function inlineImageMarker(id: string): string {
  return `![image](gugu-attachment:${id})`;
}

const INLINE_IMAGE_MARKER = /!\[image\]\(gugu-attachment:([^)\s]+)\)/g;

/** The words alone: each inline image taken out, with the space around it (a chat sends its pictures beside the words). */
export function withoutInlineImages(text: string): string {
  const run = /[ \t]*(?:!\[image\]\(gugu-attachment:[^)\s]+\)[ \t]*)+/g;
  return text.replace(run, (marker, offset: number, whole: string) => {
    const before = whole[offset - 1], after = whole[offset + marker.length];
    return before === undefined || before === '\n' || after === undefined || after === '\n' || after === '\r' ? '' : ' ';
  });
}

/** The text cut at its inline images, in order: what a conversation sends as words and pictures in place. */
export function inlineImageParts(text: string): Array<{ text: string } | { imageId: string }> {
  const parts: Array<{ text: string } | { imageId: string }> = [];
  let cursor = 0;
  for (const match of text.matchAll(INLINE_IMAGE_MARKER)) {
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index) });
    parts.push({ imageId: match[1] });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

/**
 * Serialize a mention to its canonical text form.
 *
 * Delegates to the shared `stringifyMention` so the composer's output grammar
 * and the transcript parser's input grammar cannot drift from each other.
 *
 * @param label - The full path / id stored in the `label` attr (= the target).
 * @param kind  - Mention kind ('file' | 'issue' | 'symbol' | 'custom' | null).
 * @param name  - Short display name (basename); used as the bracket label.
 */
export function serializeMentionLabel(
  label: string,
  kind: string | null,
  name?: string | null
): string {
  return stringifyMention({
    label: name ?? label,
    target: label,
    kind: kind as MentionKind | null,
  });
}

/**
 * Serialize a single ProseMirror node to its plain-text representation.
 * Exported so that `clipboardTextSerializer` (and other callers) can reuse it
 * without going through `serializeDoc`, which expects a full document root.
 */
export function serializeNode(node: Node): string {
  if (node.type.name === 'mention') {
    return mentionText(node.attrs as MentionAttrs);
  }

  if (node.type.name === 'slashCommand') {
    const token = (node.attrs as SlashCommandAttrs).token;
    if (token) return token;
    return fallbackToken((node.attrs as SlashCommandAttrs).name ?? (node.attrs as SlashCommandAttrs).id ?? '');
  }

  if (node.type.name === 'inlineImage') return inlineImageMarker((node.attrs as InlineImageAttrs).id);

  if (node.type.name === 'hardBreak') {
    return '\n';
  }

  if (node.isText) {
    return node.text ?? '';
  }

  // Recurse into block/inline containers
  const parts: string[] = [];
  node.forEach((child) => {
    parts.push(serializeNode(child));
  });
  return parts.join('');
}

/**
 * Serialize the whole editor document to a plain-text string.
 * Paragraphs are joined by a single newline; trailing newline is trimmed.
 */
export function serializeDoc(doc: Node): string {
  const paragraphs: string[] = [];

  doc.forEach((block) => {
    const parts: string[] = [];
    block.forEach((child) => {
      parts.push(serializeNode(child));
    });
    paragraphs.push(parts.join(''));
  });

  // Join paragraphs with newlines, collapse trailing blank lines
  return paragraphs.join('\n').replace(/\n+$/, '');
}

function textAndImages(text: string): Array<{ type: string; text?: string; attrs?: Record<string, unknown> }> {
  return inlineImageParts(text).map((part) => 'imageId' in part ? { type: 'inlineImage', attrs: { id: part.imageId } } : { type: 'text', text: part.text });
}

/**
 * The inverse of {@link serializeDoc} for plain text: one paragraph per line.
 *
 * Shared with the prompt-history keymap so recalling a past prompt rebuilds exactly the document
 * `setText` would have produced — a recalled prompt and a typed one must be the same thing.
 */
export function plainTextDoc(text: string, resolve?: ContextMentionProvider['resolve']) {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.length > 0 ? normalized.split('\n') : [''];
  let offset = 0;
  const references = markdownMentionReferences(normalized);
  return {
    type: 'doc',
    content: lines.map((line) => {
      const content: Array<{ type: string; text?: string; attrs?: Record<string, unknown> }> = [];
      let cursor = 0;
      for (const ref of references) {
        if (ref.start < offset || ref.end > offset + line.length) continue;
        const item = resolve?.(ref.target, ref.label) ?? (/^(?:\/|[A-Za-z]:[\\/]).*[\\/]SKILL\.md$/.test(ref.target)
          ? { id: ref.target, label: ref.target, name: ref.label, kind: 'file' as const } : null);
        if (!item) continue;
        if (ref.start > offset + cursor) content.push(...textAndImages(line.slice(cursor, ref.start - offset)));
        // Restoring enriches presentation, while preserving the serialized bracket label.
        content.push(mentionInsertContent({ ...item, name: ref.label })[0]);
        cursor = ref.end - offset;
      }
      if (cursor < line.length) content.push(...textAndImages(line.slice(cursor)));
      offset += line.length + 1;
      return { type: 'paragraph', ...(content.length ? { content } : {}) };
    }),
  };
}
