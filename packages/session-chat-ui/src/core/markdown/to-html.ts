/**
 * to-html — parsed mdast → transcript blocks, and a whole document → one HTML string.
 *
 * Each run of text-like top-level nodes becomes one `html` block, code blocks included; top-level
 * display math, diagrams, figures and pages split the runs and keep kinds of their own. The hast
 * pipeline is the shared dialect's (sanitized, math typeset), so the transcript
 * paints the markup every other markdown surface paints. The whole
 * tree goes through one `toHast` call: link and footnote definitions resolve
 * across runs.
 *
 * `documentToHtml` is the same pipeline without the split, for a page that paints a
 * whole document itself (an App page, through `gugu.markdown()`): its image chips are
 * also slots (`data-gg-image`) the page may fill with the picture once it has it.
 *
 * After the one sanitize pass this module projects three things of its own (and, for a whole document, a code block's
 * head and front matter as properties — `rehypeDocumentBlocks`):
 *  - mention chips, carrying the attributes hover and click read;
 *  - images as link chips: a picture's box is unknown until it loads, and a row's
 *    height has to be known before it paints (a transcript link's site icon is a fixed box, so it may load: the shared
 *    `rehypeLinkIcons`; a whole document fetches nothing);
 *  - a scroll box around each table, so a wide table scrolls instead of being
 *    clipped at the row's edge.
 *
 * This module is PURE: no geometry, no DOM imports.
 */

import {
  createMarkdownParser,
  markdownRehypePlugins,
  normalizeMarkdownSourceWithLines,
  rehypeLinkIcons,
  type MarkdownDialectOptions,
} from '@gugu/session-shared/markdown/dialect';
import { fileLabelParts } from '@gugu/session-shared/markdown';
import { classifyFileLink, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import type { Element, ElementContent, Root as HastRoot } from 'hast';
import { toHtml } from 'hast-util-to-html';
import type { Nodes, Root, RootContent } from 'mdast';
import { toHast, type State } from 'mdast-util-to-hast';
import { unified, type PluggableList } from 'unified';
import { fenceClosed, HTML_RENDER_LANGUAGE, HTML_RENDER_MAX_BYTES, readHtmlRenderDeclaredHeight } from '../html-render/page';
import type { Block, BlockId, HtmlBlock } from './document';
import type { MdastMention } from './mdast-mention';

/**
 * The transcript shows chat messages (delivered IM, the user's prompts) next to agent replies, so it reads with
 * chat trust. Only the transcript opts into paired disclosures. Other HTML stays literal, typed newlines
 * are line breaks and images stay nodes because the transcript paints them as link chips.
 */
export const TRANSCRIPT_DIALECT = { trust: 'chat', hardBreaks: true, keepImageNodes: true, disclosures: true } as const;

/** `id` survives the sanitize schema (clobber-prefixed), so a chip can be put back where its slot was. */
const MENTION_SLOT = 'gg-mention-';
const SANITIZED_MENTION_SLOT = `user-content-${MENTION_SLOT}`;
const ARTIFACT_TAG = 'gg-artifact';

type ArtifactNode = { type: 'ggArtifact'; index: number };

/**
 * A chat file a message links, as the host read it (`ChatSessionState.setFileReading`): its own name, and why it cannot
 * be opened from here. Its pill is built with it, so it is measured at the width its name paints at.
 */
export type FileReading = { readonly name: string | null; readonly reason: string | null };

/** What the transcript's file pills are built with: each link's reading, and what an unread-and-unnamed one says. */
export type FileLinkReadings = { readonly readings: ReadonlyMap<string, FileReading>; readonly unreadable: string };

function mentionChip(mention: MdastMention, files?: FileLinkReadings): Element {
  const id = mention.target ?? mention.label;
  const read = mention.mentionKind === 'file' ? files?.readings.get(id) : undefined;
  // Named the way the chat's pill names it: the file's own name once read, the link's words before (a bare link has none).
  const words = mention.name ?? mention.label;
  const text = read?.name ?? (read?.reason != null && (!words || words === id) ? files!.unreadable : words);
  // A file's place stays whole: the name is what gets cut when the pill is too wide (`fileLabelParts`).
  const { name, place } = mention.mentionKind === 'file' ? fileLabelParts(text) : { name: text, place: '' };
  const span = (className: string, value: string): Element => element('span', { className: [className] }, [{ type: 'text', value }]);
  const label = place ? [span('gg-md-mention-label', name), span('gg-md-mention-place', place)] : [span('gg-md-mention-label', name)];
  const icon = element('span', {
    className: ['gg-md-mention-icon'],
    dataIcon: mention.iconUrl ? 'url' : mention.mentionKind,
    dataIconUrl: mention.iconUrl,
    // A file's slot draws its family glyph (`FileMark`), read from the name.
    dataIconName: mention.mentionKind === 'file' ? name : undefined,
  });
  return element('span', {
    className: ['gg-md-mention'],
    dataMentionId: id,
    dataMentionLabel: mention.label,
    dataMentionKind: mention.mentionKind,
    dataPaneOpener: '',
    dataMentionEngine: mention.engine,
    dataMentionTitle: mention.title,
    dataUnavailable: read?.reason != null ? 'true' : undefined,
    // The label is cut to one line: the whole of it, then where it points (an unreadable file: why).
    title: read?.reason ?? [text, ...(text === id ? [] : [id]), ...(mention.title ? [mention.title] : [])].join('\n'),
  }, mention.mentionKind ? [icon, ...label] : label);
}

/**
 * A link to a chat's file is a file pill, as an `@[name](gugu-file://…)` mention is: a file mentioned in prose is drawn
 * one way however it was written (the chat bubble draws it so too). Its words are the name until the host has read the
 * file's own (`onFileLinksShown`); a bare link has no words but itself, so it is the file's mark alone until then.
 */
function fileLinkChip(link: Element, files?: FileLinkReadings): Element | null {
  const href = typeof link.properties.href === 'string' ? link.properties.href : '';
  if (!parseGroupFileLink(href)) return null;
  const text = link.children.map((node) => node.type === 'text' ? node.value : '').join('').trim();
  const label = text && text !== href ? text : '';
  return mentionChip({ type: 'mention', syntax: 'at-bracket', label: label || href, name: label, target: href, mentionKind: 'file' }, files);
}

const PICTURE_FILE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i;

/**
 * The files of a paragraph that is only pictures on the agent's computer: drawn, not named. A web address stays a chip,
 * since opening a reply must not call on a stranger's server; so does a picture inside a sentence.
 */
function pictureFiles(node: Element): string[] | null {
  if (node.tagName !== 'p') return null;
  const files: string[] = [];
  for (const child of node.children) {
    if (child.type === 'text' ? !child.value.trim() : child.type === 'element' && child.tagName === 'br') continue;
    const src = child.type === 'element' && child.tagName === 'img' ? child.properties.src : undefined;
    const link = typeof src === 'string' ? classifyFileLink(src) : undefined;
    if (link?.kind !== 'workspace-file' || !PICTURE_FILE.test(link.path)) return null;
    files.push(link.path);
  }
  return files.length ? files : null;
}

/** A paragraph `pictureFiles` named, its images now chips: the row they are drawn in. */
function pictureRow(paragraph: Element, files: readonly string[]): Element {
  const chips = paragraph.children.filter((child): child is Element => child.type === 'element' && child.tagName !== 'br');
  chips.forEach((chip, at) => { chip.properties.dataGgPicture = files[at]; });
  return element('div', { className: ['gg-md-pictures'], ...(chips.length > 1 ? { dataMany: '' } : {}) }, chips);
}

function imageChip(image: Element, slot: boolean): Element {
  const src = typeof image.properties.src === 'string' ? image.properties.src : '';
  const alt = typeof image.properties.alt === 'string' && image.properties.alt ? image.properties.alt : src;
  return element(src ? 'a' : 'span',
    { className: ['gg-md-image'], ...(src ? { href: src, dataPaneOpener: '' } : {}), ...(src && slot ? { dataGgImage: '' } : {}) },
    [{ type: 'text', value: alt }]);
}

function slotMention(child: Element, mentions: readonly MdastMention[]): MdastMention | undefined {
  const slot = typeof child.properties.id === 'string' ? child.properties.id : '';
  const index = slot.startsWith(SANITIZED_MENTION_SLOT) ? Number(slot.slice(SANITIZED_MENTION_SLOT.length)) : -1;
  return Number.isInteger(index) && index >= 0 ? mentions.at(index) : undefined;
}

/**
 * `wholeDocument`: an App page's (`documentToHtml`): its images are slots the page fills, its links stay links it routes.
 * The transcript collects file links for the host to read, and disclosure ids in paint order.
 */
function rehypeChips(mentions: readonly MdastMention[], wholeDocument = false, files?: FileLinkReadings, transcript?: { linked: Set<string>; disclosure(): void }) {
  return () => (tree: HastRoot) => {
    const visit = (parent: HastRoot | Element) => {
      parent.children = parent.children.map((child) => {
        if (child.type !== 'element') return child;
        const mention = slotMention(child, mentions);
        const chip = mention ? mentionChip(mention, files)
          // A transcript's file link is the file's pill; an App page routes its links itself.
          : child.tagName === 'a' && !wholeDocument ? fileLinkChip(child, files) : null;
        if (chip) {
          const href = chip.properties.dataMentionId;
          if (chip.properties.dataMentionKind === 'file' && typeof href === 'string' && parseGroupFileLink(href)) transcript?.linked.add(href);
          return chip;
        }
        // Surface-supplied icons and Fluent emoji are decorative fixed boxes, not message picture slots.
        if (child.tagName === 'img' && child.properties.dataLinkIcon === undefined && child.properties.dataFluentStill === undefined) {
          return imageChip(child, wholeDocument);
        }
        if (child.tagName === 'a') child.properties.dataPaneOpener = '';
        if (child.tagName === 'details') transcript?.disclosure();
        visit(child);
        if (child.tagName !== 'table') return child;
        // A table's lines (`sourceLines`) go to its scroll box: the box is the block a page meets at the top.
        const { dataLine, ...table } = child.properties;
        const line = dataLine === undefined ? {} : { dataLine };
        return { type: 'element', tagName: 'div', properties: { className: ['gg-md-table-scroll'], ...line }, children: [{ ...child, properties: table }] };
      });
    };
    // Read while the images are still images; the rows are built once they are chips.
    const pictures = wholeDocument ? [] : tree.children.map((child) => (child.type === 'element' ? pictureFiles(child) : null));
    visit(tree);
    pictures.forEach((files, at) => { if (files) tree.children[at] = pictureRow(tree.children[at] as Element, files); });
  };
}

/** A top-level node that is a block of its own (a formula); null: it is part of a text run. */
function artifactBlock(node: RootContent): Block | null {
  return node.type === 'math' ? { kind: 'math', id: '', tex: node.value } : null;
}

/** What a reader sees: mention labels and formula sources included, markup excluded. */
function readerText(node: Nodes | MdastMention): string {
  if (node.type === 'mention') return (node as MdastMention).name ?? (node as MdastMention).label;
  if (node.type === 'break') return '\n';
  if ('value' in node) return node.value;
  if ('children' in node) return (node.children as Nodes[]).map(readerText).join(node.data?.hName === 'details' ? '\n' : '');
  return '';
}

/**
 * A literal `**` still waiting for its closing pair. remark leaves an unfinished emphasis opener as text;
 * painting it would flash the marker while the stream is still delivering the closer.
 */
function hasPendingStrong(nodes: readonly Nodes[]): boolean {
  for (const node of nodes) {
    // Table cells are not held back: a literal `**` in a cell (an unquoted glob) would hide the rest of the stream.
    if (!('children' in node) || node.type === 'table') continue;
    const children = node.children as Nodes[];
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]!;
      if (child.type !== 'text') continue;
      // With one closing star missing, remark reads the second opener star as `*` + an emphasis node.
      if (child.value.endsWith('*') && children[index + 1]?.type === 'emphasis') return true;
      let candidates = 0;
      for (let i = 0; i < child.value.length - 1; i += 1) {
        if (child.value[i] !== '*' || child.value[i + 1] !== '*') continue;
        const before = child.value[i - 1];
        const after = child.value[i + 2];
        // A pair surrounded by whitespace is exponent notation or a separator (`2 ** 3`), not an opener.
        if ((before && !/\s/u.test(before)) || (after && !/\s/u.test(after))) candidates += 1;
        i += 1;
      }
      if (candidates % 2 === 1) return true;
    }
    if (hasPendingStrong(children)) return true;
  }
  return false;
}

function transcriptHast(tree: Root, markdown: string | undefined) {
  const artifacts: Block[] = [];
  const mentions: MdastMention[] = [];
  const children = tree.children.map((child): RootContent => {
    const block = artifactBlock(child);
    // While its fence streams a page is the html it is so far: it loads once, when it is whole.
    if (!block) {
      const open = child.type === 'code' && child.lang?.toLowerCase() === HTML_RENDER_LANGUAGE && !fenceClosed(markdown?.slice(child.position?.start.offset ?? 0, child.position?.end.offset ?? 0) ?? '');
      return open ? { ...child, lang: 'html' } : child;
    }
    artifacts.push(block);
    return { type: 'ggArtifact', index: artifacts.length - 1, position: child.position } as unknown as RootContent;
  });
  const hast = toHast({ type: 'root', children }, {
    handlers: {
      ggArtifact: (_state: State, node: ArtifactNode) => element(ARTIFACT_TAG, { dataIndex: node.index }),
      mention: (_state: State, node: MdastMention): Element => {
        mentions.push(node);
        return element('span', { id: `${MENTION_SLOT}${mentions.length - 1}` });
      },
    } as never,
  }) as HastRoot;
  return { artifacts, mentions, hast };
}

/** Split one message into blocks. Disclosure ids follow document order even when streaming
 * chunks group paragraphs into different blocks. The original text says whether a fence has closed. */
export function treeToBlocks(tree: Root, nextId: () => BlockId, nextDisclosure: () => string, markdown: string, files?: FileLinkReadings): Block[] {
  const { artifacts, mentions, hast } = transcriptHast(tree, markdown);
  const linked = new Set<string>();
  const disclosures: string[] = [];
  const transcript = { linked, disclosure: () => disclosures.push(nextDisclosure()) };
  const rehype = unified().use(markdownRehypePlugins(TRANSCRIPT_DIALECT, [rehypeChips(mentions, false, files, transcript), rehypeDocumentBlocks(false, FIGURES), rehypeLinkIcons])).freeze();

  // Which markdown nodes each html run came from (by source offset): their text feeds find and screen readers.
  const byOffset = new Map<number, RootContent>();
  for (const child of tree.children) {
    if (child.position?.start.offset !== undefined) byOffset.set(child.position.start.offset, child);
  }
  const claimed = new Set<RootContent>();
  type Group = { hast: ElementContent[]; md: RootContent[]; figure?: Drawn };
  const groups: Group[] = [];
  const blocks: (Block | { group: number })[] = [];
  let open: Group | null = null;
  for (const node of hast.children as ElementContent[]) {
    if (node.type === 'element' && node.tagName === ARTIFACT_TAG) {
      open = null;
      blocks.push(artifacts[Number(node.properties.dataIndex)]!);
      continue;
    }
    if (node.type === 'text' && !node.value.trim()) {
      open?.hast.push(node);
      continue;
    }
    // A figure is a run of its own: the words written after it repaint without it (a page would load again).
    const figure = node.type === 'element' ? picturesOf(node) ?? figureOf(node) : null;
    if (!open || figure) {
      open = figure ? { hast: [], md: [], figure } : { hast: [], md: [] };
      groups.push(open);
      blocks.push({ group: groups.length - 1 });
    }
    open.hast.push(node);
    const source = node.position?.start.offset === undefined ? undefined : byOffset.get(node.position.start.offset);
    if (source) {
      open.md.push(source);
      claimed.add(source);
    }
    if (figure) open = null;
  }
  // Footnotes contribute text to the final run. A link definition contributes neither text nor a paragraph break.
  const unclaimed = tree.children.filter((child) => child.type !== 'definition' && !claimed.has(child) && !artifactBlock(child));
  groups.findLast((group) => !group.figure)?.md.push(...unclaimed);

  return blocks.map((entry) => {
    if (!('group' in entry)) return { ...entry, id: nextId() } as Block;
    const group = groups[entry.group]!;
    linked.clear();
    disclosures.length = 0;
    const clean = rehype.runSync({ type: 'root', children: group.hast } as never) as unknown as HastRoot;
    const block: HtmlBlock = {
      kind: 'html',
      id: nextId(),
      html: toHtml(clean),
      text: group.md.map((node) => readerText(node)).join('\n\n'),
    };
    if (hasPendingStrong(group.md as Nodes[])) block.pendingStrong = true;
    if (disclosures.length) block.disclosures = [...disclosures];
    if (linked.size) block.fileLinks = [...linked];
    if (group.figure) block.figure = group.figure;
    return block;
  });
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

/**
 * A whole document → one sanitized HTML string for `.gg-md`, with the transcript's image chips and table scroll boxes
 * (an image is a link chip in either trust: nothing is fetched on render). Each chip with a source is marked
 * `data-gg-image`: the App page's renderer puts the picture in it when the source names a file (markdown-entry.ts).
 * `document` trust keeps raw HTML for the sanitizer to read; `chat` has turned it into text before.
 * `surface`: the caller's own marks on the sanitized tree (a chat bubble's link pills), before the chips are made.
 */
export function documentToHtml(text: string, options: MarkdownDialectOptions & { sourceLines?: boolean; figures?: readonly FigureKind[] }, surface: PluggableList = []): string {
  const parser = createMarkdownParser(options);
  const source = normalizeMarkdownSourceWithLines(text);
  // The text goes with the tree: a transform that splits a text node reads its source to keep each part's lines (hard breaks).
  const tree = parser.runSync(parser.parse(source.text), source.text) as Root;
  // The dialect turned a leading `---` block into a yaml code node; a fenced ```yaml on line 1 starts with fences, not `---`.
  const frontmatter = !!options.frontmatter && /^---\r?\n/.test(source.text) && tree.children[0]?.type === 'code';
  const hast = toHast(tree, { allowDangerousHtml: options.trust === 'document' }) as HastRoot;
  const after = [...surface, ...(options.sourceLines ? [rehypeSourceLines(source.lineOf, source.text)] : []), rehypeChips([], true), rehypeDocumentBlocks(frontmatter, options.figures ?? FIGURES)];
  const rehype = unified().use(markdownRehypePlugins(options, after)).freeze();
  return toHtml(rehype.runSync(hast as never) as unknown as HastRoot);
}

function isDisplayMath(node: Element): boolean {
  return node.tagName === 'pre' && node.children.some((child) =>
    child.type === 'element' && (child.properties.className as string[] | undefined)?.includes('language-math'));
}

/** The body's lines, excluding a code block's opening fence and any matching closing fence. */
function codeBodyLines(lines: readonly string[], { start, end }: NonNullable<Element['position']>, inPre: boolean) {
  const fence = inPre ? /^(`{3,}|~{3,})/.exec(lines[start.line - 1]?.slice(start.column - 1) ?? '')?.[1] : undefined;
  const closed = !!fence && end.line > start.line && (lines[end.line - 1]?.trim().startsWith(fence) ?? false);
  const first = start.line + (fence ? 1 : 0);
  return { first, last: Math.max(first, end.line - (closed ? 1 : 0)) };
}

/**
 * `sourceLines`: each top-level block — and each list item and table row in it, the blocks a line is picked in — says
 * the lines of the given text it was written on: `data-line="3-5"` (from 1), so a page can find a line's block and a
 * block's lines. After the sanitizer, which keeps each node's position; read back through the rewrites (`lineOf`: a
 * one-line `$$…$$` is set as three). Display math says them on a `div` around its `pre`: KaTeX, after this, replaces the
 * `pre` whole.
 *
 * A selection's lines come from finer marks, `data-file-source-start` / `-end` (the contract of the desktop's own file
 * preview): each run of the source's text is a `span` saying its first and last line, and a code block's `code` the lines
 * of its body (not its fences). The page's own text between blocks (the newlines HTML puts around a loose list item's
 * paragraphs, a code block's language) has none, so it is never counted as a line of the file.
 */
function rehypeSourceLines(lineOf: (line: number) => number, source: string) {
  const lines = source.split(/\r?\n/);
  const sourceMarks = (first: number, last: number) => ({ dataFileSourceStart: lineOf(first), dataFileSourceEnd: lineOf(last) });
  const stamp = (nodes: ElementContent[] | HastRoot['children'], top: boolean, inPre: boolean) => {
    nodes.forEach((node, i) => {
      if (node.type === 'text') {
        // Blank text says nothing (and a span between raw HTML's table rows would be moved out of the table).
        if (node.position && node.value.trim()) nodes[i] = element('span', sourceMarks(node.position.start.line, node.position.end.line), [node]);
        return;
      }
      if (node.type !== 'element') return;
      if (node.position && (top || node.tagName === 'li' || node.tagName === 'tr')) {
        const dataLine = `${lineOf(node.position.start.line)}-${lineOf(node.position.end.line)}`;
        if (isDisplayMath(node)) nodes[i] = { type: 'element', tagName: 'div', properties: { dataLine, ...sourceMarks(node.position.start.line, node.position.end.line) }, children: [node] };
        else node.properties = { ...node.properties, dataLine };
      }
      // Code and math renderers consume their raw text: their element says the lines, their text stays as it is.
      if (node.tagName === 'code' && node.position) {
        const { first, last } = codeBodyLines(lines, node.position, inPre);
        const marks = sourceMarks(first, last);
        // KaTeX replaces an inline formula's `code` whole: its lines go on a span around it.
        if (!inPre && (node.properties.className as string[] | undefined)?.includes('language-math')) nodes[i] = element('span', marks, [node]);
        else node.properties = { ...node.properties, ...marks };
        return;
      }
      stamp(node.children, false, node.tagName === 'pre');
    });
  };
  return () => (tree: HastRoot) => stamp(tree.children, true, false);
}

const element = (tagName: string, properties: Element['properties'], children: ElementContent[] = []): Element => ({ type: 'element', tagName, properties, children });
const textOf = (node: ElementContent): string => (node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(textOf).join('') : '');

/** Front matter as `key: value` pairs, or null when any line is more than that (nesting, lists, block scalars). */
function propertiesOf(yaml: string): [string, string][] | null {
  const pairs: [string, string][] = [];
  for (const line of yaml.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const pair = /^([^\s:#][^:]*):[ \t]+(\S.*)$/.exec(line);
    if (!pair || /^[|>]/.test(pair[2]!)) return null;
    pairs.push([pair[1]!.trim(), pair[2]!.trim().replace(/^(["'])(.*)\1$/, '$2')]);
  }
  return pairs.length ? pairs : null;
}

/**
 * A document's own furniture, for a page that paints a whole document (`documentToHtml`; the transcript draws code
 * blocks itself): each code block gets a head with its language and a copy button (`data-gg-copy`, which the page
 * wires), and plain `key: value` front matter reads as a property list (`dl.gg-md-props`) instead of a yaml block.
 * Both keep the block's `data-line`. Built after the sanitizer from its output: only text and fixed markup go in.
 * A fence that is drawn (`figures`) is the box its surface draws it in (figures.ts), holding its source.
 */
function rehypeDocumentBlocks(frontmatter: boolean, figures: readonly FigureKind[]) {
  return () => (tree: HastRoot) => {
    const first = tree.children.findIndex((node) => node.type === 'element');
    const dress = (nodes: ElementContent[], top: boolean): ElementContent[] => nodes.map((node, index) => {
      if (node.type !== 'element') return node;
      if (node.tagName === 'pre') return dressPre(node, top ? { figures, frontmatter: frontmatter && index === first } : null);
      // A block inside a list item or a quote is dressed as code too; a figure is drawn only as a block of the body.
      if (node.tagName !== 'table') node.children = dress(node.children, false);
      return node;
    });
    tree.children = dress(tree.children as ElementContent[], true);
  };
}

/** `body`: the `pre` is a block of the body, which may be a figure or the document's front matter. */
function dressPre(pre: Element, body: { figures: readonly FigureKind[]; frontmatter: boolean } | null): Element {
  const code = pre.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code');
  const lang = ((code?.properties.className as string[] | undefined) ?? []).find((name) => name.startsWith('language-'))?.slice(9) ?? '';
  // Math is set by KaTeX after this.
  if (!code || lang === 'math') return pre;
  const { dataLine, ...properties } = pre.properties;
  const line = dataLine === undefined ? {} : { dataLine };
  const { dataFileSourceStart, dataFileSourceEnd, metastring } = code.properties;
  const marks = dataFileSourceStart === undefined ? {} : { dataFileSourceStart, dataFileSourceEnd };
  const figure = body && figureOf(pre);
  if (figure && body.figures.includes(figure.kind)) {
    const declared = figure.kind === HTML_RENDER_LANGUAGE ? readHtmlRenderDeclaredHeight(typeof metastring === 'string' ? metastring : undefined) : undefined;
    const box = { className: ['gg-md-figure', FIGURE_CLASS[figure.kind]], dataGgFigure: figure.kind, ...(declared === undefined ? {} : { dataDeclared: declared }), ...line, ...marks };
    return element('div', box, [{ ...pre, properties }]);
  }
  const pairs = body?.frontmatter && lang === 'yaml' ? propertiesOf(textOf(code)) : null;
  if (pairs) return element('dl', { className: ['gg-md-props'], ...line, ...marks }, pairs.flatMap(([key, value]) => [element('dt', {}, [{ type: 'text', value: key }]), element('dd', {}, [{ type: 'text', value }])]));
  return codeFigure({ ...pre, properties }, lang, line);
}

export type FigureKind = 'mermaid' | 'svg' | 'html-render';
type Figure = { kind: FigureKind; source: string };
type Drawn = Figure | { kind: 'pictures'; source: string };
const picturesOf = (node: Element): Drawn | null => { const files = pictureFiles(node); return files && { kind: 'pictures', source: files.join('\n') }; };
const FIGURES: readonly FigureKind[] = ['mermaid', 'svg', HTML_RENDER_LANGUAGE];
const FIGURE_CLASS: Record<FigureKind, string> = { mermaid: 'gg-md-mermaid', svg: 'gg-md-svg-box', 'html-render': 'gg-md-html-render' };

/** Whether the text opens a fence that is drawn: something the agent made to be looked at, not just said. */
export function drawsFigure(text: string): boolean {
  return FIGURE_FENCE.test(text);
}
const FIGURE_FENCE = new RegExp(`^[ \\t]*(?:\`{3,}|~{3,})[ \\t]*(?:${[...FIGURES, 'mmd'].join('|')})(?=\\s|$)`, 'm');

/** The figure a code block is the source of (its fence names one); a page too large to frame is the code it is. */
function figureOf(pre: Element): Figure | null {
  const code = pre.tagName === 'pre' ? pre.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code') : undefined;
  const lang = ((code?.properties.className as string[] | undefined) ?? []).find((name) => name.startsWith('language-'))?.slice(9);
  const kind = lang === 'mmd' ? 'mermaid' : FIGURES.find((known) => known === lang);
  if (!code || !kind) return null;
  const source = textOf(code).replace(/\n$/, '');
  return kind === HTML_RENDER_LANGUAGE && new TextEncoder().encode(source).length > HTML_RENDER_MAX_BYTES ? null : { kind, source };
}

/** A code block as every surface paints it: its language and a copy button (`data-gg-copy`, which the surface answers) above its `pre`. */
function codeFigure(pre: Element, lang: string, properties: Element['properties'] = {}): Element {
  const head = element('div', { className: ['gg-md-code-head'] }, [
    element('span', {}, lang ? [{ type: 'text', value: lang }] : []),
    element('button', { type: 'button', className: ['gg-md-copy'], dataGgCopy: '' }),
  ]);
  return element('div', { className: ['gg-md-code'], ...properties }, [head, pre]);
}

/** Text that must never be read as markdown (hook output): one paragraph, spaces and line breaks kept. */
export function plainTextBlock(id: BlockId, text: string): HtmlBlock {
  return { kind: 'html', id, html: `<p class="gg-md-plain">${text.replace(/[&<>]/g, (c) => ESCAPES[c]!)}</p>`, text };
}
