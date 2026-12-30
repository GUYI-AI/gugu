import { conversationLink, guguLinkScheme, linkPillTarget, parseGroupFileLink, parseGuguLink, parseShortRef, SHORT_REF_IN_TEXT } from '@gugu/core/shared/ui/guguLink';
import { uuidPrefixRange } from '@gugu/core/shared/idPrefix';
import { publicWebUrl } from '@gugu/core/shared/publicWebHost';
/**
 * #1536/#1734 Surfaces share this parser and sanitizer; per-surface rendering rules belong here.
 * Shared Markdown grammar and sanitizer. Chat renders HTML literally and hides comments. The transcript opts into paired disclosures.
 * Group-file images use the reader's access. Public web images use the cookie-free host fetch.
 * Other chat images stay literal. Document Markdown sanitizes parsed HTML and renders images.
 */
import type { Link, Nodes, Parent, Root, RootContent, Text } from 'mdast';
import { normalizeLatexMathDelimitersWithLines } from '@gugu/core/shared/markdownMath.mjs';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified, type Pluggable, type PluggableList } from 'unified';
import { CJK_URL_STOPS, GUGU_SCHEME, GUGU_LINK_IN_TEXT, normalizeWindowsMarkdownFileLinks, trimBareGuguLink } from './mention-grammar';
import { remarkPandocDollarMath } from './pandoc-dollar-math';
import { remarkHtmlRenderFenceSources } from './html-render-fence';
import { remarkChatDetails } from './chat-details';
import { remarkWindowsPathBackslash } from './windows-path-backslash';

export { disclosureDepthChange } from './chat-details';
export { hookLinkIconFallback, rehypeLinkIcons } from './link-icons';

export type MarkdownTrust = 'chat' | 'document';

export type MarkdownDialectOptions = {
  trust: MarkdownTrust;
  /** The session transcript can remeasure a native disclosure. Other chat surfaces keep the tags literal. */
  disclosures?: boolean;
  /** Render a single `\n` inside a paragraph as a line break (typed human messages). */
  hardBreaks?: boolean;
  /** Parse a leading `---` YAML block as frontmatter and show it as a yaml code block (files only). */
  frontmatter?: boolean;
  /** `chat` trust: images stay image nodes, for a surface that paints them without loading them (link chips). */
  keepImageNodes?: boolean;
  /** The chat this text is a message of: its `msg:` / `session:` ids are links (remarkShortRefLinks), messages resolved there. */
  messageChat?: string;
};

/** String-level rewrites that must happen before tokenising (a parsed tree has already decided what is math). */
export function normalizeMarkdownSource(text: string): string {
  return normalizeMarkdownSourceWithLines(text).text;
}

/**
 * The same rewrites, and `lineOf(n)`: the given text's line (from 1) that the rewritten text's line n came from — what a
 * parsed node's position says, read back in the lines a person wrote. (The file links are rewritten line by line.)
 */
export function normalizeMarkdownSourceWithLines(text: string): { text: string; lineOf: (line: number) => number } {
  const math = normalizeLatexMathDelimitersWithLines(text);
  return { text: normalizeWindowsMarkdownFileLinks(math.text), lineOf: math.lineOf };
}

const BARE_URL = new RegExp(String.raw`^(https?:\/\/|mailto:|www\.|${GUGU_SCHEME})`, 'i');
function remarkCjkAutolinkBoundary() {
  return (tree: Root) => {
    const visit = (parent: Parent) => {
      for (let i = 0; i < parent.children.length; i += 1) {
        const node = parent.children[i] as Nodes;
        if (node.type === 'link' && isBareUrl(node)) {
          const cut = [...node.url].findIndex((ch) => CJK_URL_STOPS.has(ch));
          if (cut > 0) {
            const chars = [...node.url];
            const url = chars.slice(0, cut).join('');
            const rest: Text = { type: 'text', value: chars.slice(cut).join('') };
            parent.children.splice(i, 1, { ...node, url, children: [{ type: 'text', value: url }] }, rest);
            i += 1;
          }
        } else if ('children' in node) {
          visit(node as Parent);
        }
      }
    };
    visit(tree);
  };
}

/**
 * A bare gugu link in prose (a group's file, a conversation or message, a widget, a session) is a link, the same node `[…](gugu…)`
 * parses to: the tools hand agents these links bare, and GFM autolinks only `http(s)://`, `www.` and mail. Alone in its
 * paragraph a message or widget link is still a reference block (messageReferenceBlocks). Trailing sentence punctuation stays prose, as GFM
 * leaves it out of an autolink; CJK punctuation is cut by the autolink boundary that runs next.
 */
function remarkBareGuguLinks() {
  return (tree: Root) => linkProse(tree, bareGuguLinks);
}

/** Each prose text node outside a link, split by `split` into text and links. */
function linkProse(tree: Root, split: (node: Text) => Array<Text | Link>) {
  const visit = (parent: Parent) => {
    parent.children = parent.children.flatMap((child) => {
      const node = child as Nodes;
      if (node.type === 'text') return split(node) as RootContent[];
      if ('children' in node && node.type !== 'link' && node.type !== 'linkReference') visit(node as Parent);
      return [child];
    });
  };
  visit(tree);
}

/** Resolve short references in the message's own chat and in the reader's sessions. */
function remarkShortRefLinks(chatId: string) {
  return (tree: Root) => linkProse(tree, (node) => splitProseLinks(node, SHORT_REF_IN_TEXT, (label) => {
    const url = shortRefHref(label, chatId);
    return url ? { url, label } : null;
  }));
}

function shortRefHref(label: string, chatId: string): string | null {
  const ref = parseShortRef(label);
  if (!ref) return null;
  return ref.kind === 'msg' && !uuidPrefixRange(ref.id) ? conversationLink(chatId, ref.id) : ref.kind + ':' + ref.id;
}

function bareGuguHref(text: string): string | null {
  const url = trimBareGuguLink(text);
  return parseGuguLink(url) ? url : null;
}

function bareGuguLinks(node: Text): Array<Text | Link> {
  return splitProseLinks(node, GUGU_LINK_IN_TEXT, (text) => {
    const url = bareGuguHref(text);
    return url ? { url, label: url } : null;
  });
}

function splitProseLinks(node: Text, pattern: RegExp, project: (text: string) => { url: string; label: string } | null): Array<Text | Link> {
  const out: Array<Text | Link> = [];
  let at = 0;
  for (const match of node.value.matchAll(pattern)) {
    const link = project(match[0]);
    if (!link) continue;
    if (match.index > at) out.push({ type: 'text', value: node.value.slice(at, match.index) });
    out.push({ type: 'link', url: link.url, children: [{ type: 'text', value: link.label }] });
    at = match.index + link.label.length;
  }
  if (out.length === 0) return [node];
  if (at < node.value.length) out.push({ type: 'text', value: node.value.slice(at) });
  return out;
}

function isBareUrl(link: Link): boolean {
  const only = link.children[0];
  return link.children.length === 1 && only.type === 'text' && only.value === link.url && BARE_URL.test(link.url);
}

/**
 * The grammar. `remark-cjk-friendly` must run before gfm, its strikethrough twin after. Single-dollar math is read the
 * pandoc way (no space inside the dollars, no digit right after the closing one), so prices stay prose.
 * Strikethrough takes two tildes (`singleTilde: false`, what GFM itself specifies): with one, two home paths on a line
 * (`~/周报.md、~/周报-claude.md`) struck out everything between them (#7199) — agents write `~/…` all the time.
 */
const GRAMMAR: PluggableList = [
  remarkCjkFriendly,
  [remarkGfm, { singleTilde: false }],
  [remarkCjkFriendlyGfmStrikethrough, { singleTilde: false }],
  remarkBareGuguLinks,
  remarkCjkAutolinkBoundary,
  [remarkMath, { singleDollarTextMath: true }],
  remarkPandocDollarMath,
  remarkWindowsPathBackslash,
];

const parser = unified().use(remarkParse).use(GRAMMAR).freeze();

/** Parse with the dialect's grammar (no transforms) — for callers that must agree with what renders. */
export function parseMarkdown(text: string): Root {
  return parser.parse(text);
}

export type MessageReferenceTarget =
  | { kind: 'message'; chatId: string; messageId: string }
  | { kind: 'widget'; widgetId: string };

export interface MessageReferenceBlock {
  start: number;
  end: number;
  href: string;
  target: MessageReferenceTarget;
}

/** The same four top-level reference paragraphs for message rendering and pre-send access checks. */
export function messageReferenceBlocks(source: string): { content: string; blocks: readonly MessageReferenceBlock[] } {
  const content = normalizeMarkdownSource(source);
  const blocks: MessageReferenceBlock[] = [];
  for (const node of parseMarkdown(content).children) {
    if (node.type !== 'paragraph' || node.children.length !== 1) continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start == null || end == null) continue;
    const href = referenceHref(node.children[0], content.slice(start, end).trim());
    if (!href || !/^gugu-(chat|widget):\/\//i.test(href)) continue;
    const target = referenceTarget(href);
    if (!target) continue;
    blocks.push({ start, end, href, target });
    if (blocks.length === 4) break;
  }
  return { content, blocks };
}

function referenceHref(only: Extract<RootContent, { type: 'paragraph' }>['children'][number], raw: string): string | null {
  return only.type === 'text' && only.value === raw ? raw
    : only.type === 'link' && (raw === `<${only.url}>` || raw === only.url) ? only.url : null;
}

function referenceTarget(href: string): MessageReferenceTarget | null {
  const parsed = parseGuguLink(href);
  return parsed?.kind === 'widget' ? parsed
    : parsed?.kind === 'chat' && parsed.messageId ? { kind: 'message', chatId: parsed.chatId, messageId: parsed.messageId } : null;
}

/** Preview only the same parsed blocks. Labels never include a quoted message's body; `words` are the reader's language. */
export function messageReferencePreview(
  parsed: ReturnType<typeof messageReferenceBlocks>,
  widgetText: (target: MessageReferenceTarget) => string | undefined,
  words: { quote: string; message: string },
): string {
  const pieces: string[] = [];
  let start = 0;
  for (const block of parsed.blocks) {
    pieces.push(parsed.content.slice(start, block.start));
    const text = widgetText(block.target);
    pieces.push(text ? `${words.quote} ${text}` : block.target.kind === 'widget' ? words.quote : words.message);
    start = block.end;
  }
  pieces.push(parsed.content.slice(start));
  return pieces.join('');
}

/** Explicit @[label](target) references, using the same AST as message rendering. */
export function markdownMentionReferences(text: string): Array<{ start: number; end: number; label: string; target: string }> {
  if (!text.includes('@[')) return [];
  const references: Array<{ start: number; end: number; label: string; target: string }> = [];
  const labelOf = (node: Nodes): string =>
    'value' in node ? node.value : 'children' in node ? node.children.map(labelOf).join('') : '';
  const walk = (parent: Nodes) => {
    if (!('children' in parent)) return;
    const children = parent.children;
    children.forEach((node, index) => {
      if (node.type === 'link') {
        const previous = index === 0 ? undefined : children[index - 1];
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (previous?.type !== 'text' || !previous.value.endsWith('@') || start == null || end == null) return;
        if (mentionMarkStart(text, start)) {
          references.push({ start: start - 1, end, label: labelOf(node), target: node.url });
        }
      } else if ('children' in node) {
        walk(node);
      }
    });
  };
  walk(parseMarkdown(text));
  return references;
}

function mentionMarkStart(text: string, start: number): boolean {
  let slashes = 0;
  for (let at = start - 2; at >= 0 && text[at] === '\\'; at--) slashes++;
  return text[start - 1] === '@' && slashes % 2 === 0;
}

export type LinkPillReference = { start: number; end: number; href: string; target: NonNullable<ReturnType<typeof linkPillTarget>> };

/** Source spans of the message dialect's inline reference pills, before any Markdown decoration. */
export function linkPillReferences(source: string, messageChat?: string): LinkPillReference[] {
  if (!source.includes(':')) return [];
  const links: LinkPillReference[] = [];
  const add = (start: number, end: number, href: string) => {
    const target = linkPillTarget(href);
    if (target && (target.kind !== 'msg' || messageChat)) links.push({ start, end, href, target });
  };
  const walk = (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start != null && end != null && node.type === 'link') {
      add(mentionMarkStart(source, start) ? start - 1 : start, end, node.url);
    } else if (start != null && end != null && node.type === 'text') {
      const raw = source.slice(start, end);
      for (const match of raw.matchAll(GUGU_LINK_IN_TEXT)) {
        const href = bareGuguHref(match[0]);
        if (href) add(start + match.index, start + match.index + href.length, href);
      }
      if (messageChat) for (const match of raw.matchAll(SHORT_REF_IN_TEXT)) {
        const href = shortRefHref(match[0], messageChat);
        if (href) add(start + match.index, start + match.index + match[0].length, href);
      }
    } else if ('children' in node) {
      node.children.forEach(walk);
    }
  };
  walk(parseMarkdown(source));
  // A short reference inside the fragment of a full URL belongs to that URL.
  const disjoint: LinkPillReference[] = [];
  for (const link of links.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if ((disjoint.at(-1)?.end ?? 0) <= link.start) disjoint.push(link);
  }
  return disjoint;
}

function imageLiteral(node: Nodes): string {
  if (node.type === 'image') return `![${node.alt ?? ''}](${node.url}${node.title ? ` "${node.title}"` : ''})`;
  if (node.type !== 'imageReference') return '';
  if (node.referenceType === 'collapsed') return `![${node.alt ?? ''}][]`;
  if (node.referenceType === 'shortcut') return `![${node.alt ?? ''}]`;
  return `![${node.alt ?? ''}][${node.label ?? node.identifier}]`;
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g;

/**
 * `chat` trust: raw HTML and images become their literal source text. HTML that is only comments is dropped, as a
 * document drops it (the sanitizer); an image of a group's file or a public web address stays an image (Markdown draws it).
 */
function remarkLiteralizeUntrusted(options: { keepImages?: boolean } = {}) {
  return (tree: Root) => {
    const visit = (parent: Parent) => {
      parent.children = parent.children.flatMap((child) => {
        const node = child as Nodes;
        if (node.type === 'html') return node.value.replace(HTML_COMMENT, '').trim() ? [{ type: 'text', value: node.value } as Text as RootContent] : [];
        if (node.type === 'image' && (parseGroupFileLink(node.url) || publicWebUrl(node.url))) return [child];
        if ((node.type === 'image' || node.type === 'imageReference') && !options.keepImages) {
          return [{ type: 'text', value: imageLiteral(node) } as Text as RootContent];
        }
        if ('children' in node) visit(node as Parent);
        return [child];
      });
    };
    visit(tree);
  };
}

/** A `\n` inside a text node becomes a `break` (a typed Shift+Enter is an intended line break). */
function remarkHardBreaks() {
  return (tree: Root, file: { value: unknown }) => {
    const visit = (parent: Parent) => {
      parent.children = parent.children.flatMap((child) => {
        const node = child as Nodes;
        if (node.type === 'text' && node.value.includes('\n')) {
          const positions = hardBreakPositions(node, String(file.value));
          return node.value.split(/\r?\n/).flatMap((part, i) => {
            const out: RootContent[] = i > 0 ? [{ type: 'break' }] : [];
            if (part) out.push({ type: 'text', value: part, ...(positions?.[i] ? { position: positions[i] } : {}) });
            return out;
          });
        }
        if ('children' in node) visit(node as Parent);
        return [child];
      });
    };
    visit(tree);
  };
}

/** A decoded newline entity adds a display break but stays on its original source line. */
function hardBreakPositions(node: Text, source: string): Text['position'][] | undefined {
  const start = node.position?.start, end = node.position?.end;
  if (start?.offset === undefined || end?.offset === undefined) return undefined;
  const raw = source.slice(start.offset, end.offset);
  const positions: Text['position'][] = [];
  let point = start, previous = 0;
  for (const match of raw.matchAll(/\r\n|\r|\n|&(?:NewLine|#0*10|#[xX]0*[aA]);/g)) {
    if (match[0].startsWith('&')) {
      let slashes = 0;
      for (let i = match.index - 1; i >= 0 && raw[i] === '\\'; i--) slashes++;
      if (slashes % 2) continue;
    }
    const at = { line: point.line, column: point.column + match.index - previous, offset: start.offset + match.index };
    positions.push({ start: point, end: at });
    const next = match.index + match[0].length;
    point = match[0].startsWith('&')
      ? { line: at.line, column: at.column + match[0].length, offset: start.offset + next }
      : { line: at.line + 1, column: 1, offset: start.offset + next };
    previous = next;
  }
  positions.push({ start: point, end });
  return positions.length === node.value.split(/\r?\n/).length ? positions : undefined;
}

/** Frontmatter is shown as a yaml code block — never as a setext heading (#5375). */
function remarkFrontmatterAsCode() {
  return (tree: Root) => {
    const first = tree.children.at(0);
    if (first?.type !== 'yaml') return;
    tree.children[0] = { type: 'code', lang: 'yaml', value: first.value, position: first.position };
  };
}

/** A fence's header (```html-render height=320) goes with its `code` element as `metastring`, for a code renderer to read. */
function remarkCodeMeta() {
  return (tree: Root) => {
    const visit = (parent: Parent) => {
      for (const child of parent.children as Nodes[]) {
        if (child.type === 'code' && child.meta) child.data = { ...child.data, hProperties: { ...child.data?.hProperties, metastring: child.meta } };
        else if ('children' in child) visit(child as Parent);
      }
    };
    visit(tree);
  };
}

/** A frozen parser with the dialect; `extra` remark transforms (a surface's own) run after the dialect's. */
export function createMarkdownParser(options: MarkdownDialectOptions, extra: PluggableList = []) {
  return unified().use(remarkParse).use(markdownRemarkPlugins(options)).use(extra).freeze();
}

export function markdownRemarkPlugins(options: MarkdownDialectOptions): PluggableList {
  const literalize: Pluggable = [remarkLiteralizeUntrusted, { keepImages: options.keepImageNodes }];
  return [
    ...(options.frontmatter ? [remarkFrontmatter, remarkFrontmatterAsCode] : []),
    ...(options.trust === 'chat' && options.disclosures ? [remarkChatDetails] : []),
    ...GRAMMAR,
    remarkHtmlRenderFenceSources,
    remarkCodeMeta,
    ...(options.trust === 'chat' ? [literalize] : []),
    ...(options.hardBreaks ? [remarkHardBreaks] : []),
    ...(options.messageChat ? [[remarkShortRefLinks, options.messageChat] as Pluggable] : []),
  ];
}

/** A Windows drive path (`C:\…`, `C:/…`) reads to the sanitizer as a one-letter scheme; no URL scheme is one letter. */
const DRIVE_LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].flatMap((letter) => [letter, letter.toLowerCase()]);

/**
 * GitHub's schema plus `tel:` links, `msg:` / `session:` short ids (remarkShortRefLinks), Windows drive paths and `file:` URLs (agents link files those ways;
 * the host classifies and opens them) and `gugu-file:` links to a group's files (摩擦单 F10 — without it the link lost its href and
 * clicked to nothing). An image may name a group's file too (`![](gugu-file://<id>)`): an App page's markdown loads it
 * through the host (`gugu.markdown()`). Math is typeset after sanitizing, so KaTeX output is not filtered.
 */
export const MARKDOWN_SANITIZE_SCHEMA = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'tel', 'msg', 'session', 'file', 'gugu-file', 'gugu-chat', 'gugu-widget', guguLinkScheme({ tier: 'production', devLaunch: false }), guguLinkScheme({ tier: 'beta', devLaunch: false }), guguLinkScheme({ tier: undefined, devLaunch: true }), ...DRIVE_LETTERS],
    src: [...(defaultSchema.protocols?.src ?? []), 'gugu-file', ...DRIVE_LETTERS],
  },
  // A fence's header (```html-render height=320), which a code renderer reads as `meta`; text, never a URL.
  attributes: { ...defaultSchema.attributes, code: [...(defaultSchema.attributes?.code ?? []), 'metastring'] },
};

// KaTeX renders top-level `\\` in display math but warns that it is not portable LaTeX. Gugu never compiles
// with real LaTeX, so only that warning is noise; every other strict diagnostic stays a warning.
const KATEX_OPTIONS = {
  errorColor: 'currentColor',
  strict: (code: string) => (code === 'newLineInDisplayMode' ? 'ignore' : 'warn'),
};

/** GitHub's heading anchor: lower-cased; all but letters, marks, numbers, `_`, `-` and spaces dropped; spaces → `-`. */
export function githubSlug(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };
const hastText = (node: HastNode): string =>
  node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(hastText).join('');

/**
 * Headings carry GitHub's anchor ids (#6950): `## Install Steps` → `install-steps`, its repeat `install-steps-1`,
 * `### 中文 标题` → `中文-标题`, counted per document as github-slugger counts. It runs before the sanitizer, which
 * prefixes every id (`clobberPrefix` → `user-content-install-steps`) exactly as GitHub's does, so a document's ids
 * never clobber the app's; a `#install-steps` link resolves to the prefixed id (`revealMarkdownAnchor`).
 */
function rehypeHeadingIds() {
  return (tree: HastNode) => {
    const taken = new Map<string, number>();
    const visit = (node: HastNode) => {
      if (node.type === 'element' && /^h[1-6]$/.test(node.tagName ?? '') && !node.properties?.id) {
        const base = githubSlug(hastText(node));
        if (base) {
          let slug = base;
          while (taken.has(slug)) {
            const count = (taken.get(base) ?? 0) + 1;
            taken.set(base, count);
            slug = `${base}-${count}`;
          }
          taken.set(slug, 0);
          node.properties = { ...node.properties, id: slug };
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

const classesOf = (node: HastNode): unknown[] => (Array.isArray(node.properties?.className) ? (node.properties.className as unknown[]) : []);

/** A document page marks source lines with a span around each formula and each run of text (to-html.ts): what it holds. */
const unmarked = (node: HastNode): HastNode =>
  node.tagName === 'span' && node.properties?.dataFileSourceStart !== undefined && node.children?.length === 1 ? node.children[0]! : node;

/**
 * @@@no-mathml. Chromium's MathML stylesheet makes unrelated DOM insertions restyle later siblings.
 * Keep the TeX annotation as the accessible math name and as selectable text in the hidden span.
 */
function rehypeMathWithoutMathml() {
  return (tree: HastNode) => {
    const visit = (node: HastNode): void => {
      const copy = classesOf(node).includes('katex') ? node.children?.find((child) => classesOf(child).includes('katex-mathml')) : undefined;
      if (copy) {
        const source = (function find(inside: HastNode): HastNode | undefined {
          if (inside.tagName === 'annotation') return inside;
          for (const child of inside.children ?? []) { const found = find(child); if (found) return found; }
          return undefined;
        })(copy);
        if (!source) throw new Error('KaTeX output carries no TeX annotation to keep as the formula\'s accessible name');
        const tex = hastText(source);
        node.properties = { ...node.properties, role: 'math', ariaLabel: tex };
        // Zero-size text: selected and copied with the formula, but it draws no line boxes of its own (in KaTeX's
        // one-pixel hidden box the source would otherwise wrap into a column of them).
        copy.properties = { ...copy.properties, style: 'font-size:0' };
        copy.children = [{ type: 'text', value: tex }];
        return;
      }
      node.children?.forEach(visit);
      // A line may break after a formula's box, whatever follows: its closing punctuation would open the next line alone.
      node.children?.forEach((child, index, siblings) => {
        const next = siblings[index + 1];
        const text = next && unmarked(next);
        const mark = text?.type === 'text' && classesOf(unmarked(child)).includes('katex') ? /^[,.;:!?)\]，。、；：！？）」』】》]+/.exec(text.value ?? '')?.[0] : undefined;
        if (!mark) return;
        const taken: HastNode = { type: 'text', value: mark };
        siblings[index] = { type: 'element', tagName: 'span', properties: { style: 'white-space:nowrap' }, children: [child, text === next ? taken : { ...next, children: [taken] }] };
        text!.value = text!.value!.slice(mark.length);
      });
    };
    visit(tree);
  };
}

/**
 * `afterSanitize` is where a surface projects its own interactive pieces (the transcript's mention and image
 * chips) — after the one sanitize pass, so they never need an exception in the shared schema.
 */
export function markdownRehypePlugins(
  options: MarkdownDialectOptions,
  afterSanitize: PluggableList = []
): PluggableList {
  return [
    ...(options.trust === 'document' ? [rehypeRaw] : []),
    rehypeHeadingIds,
    [rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA],
    ...afterSanitize,
    [rehypeKatex, KATEX_OPTIONS],
    rehypeMathWithoutMathml,
  ];
}
