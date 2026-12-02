import { conversationLink, guguLinkScheme, parseGroupFileLink, parseGuguLink, parseShortRef, SHORT_REF_IN_TEXT } from '@gugu/core/shared/ui/guguLink';
import { uuidPrefixRange } from '@gugu/core/shared/idPrefix';
import { publicWebUrl } from '@gugu/core/shared/publicWebHost';
/**
 * The one markdown dialect of Gugu.
 *
 * Every surface parses with these remark plugins, sanitizes with this schema and
 * normalizes source text with `normalizeMarkdownSource` — the React `<Markdown>`
 * component (chat, previews, documents) and the transcript's DOM blocks alike. A
 * message therefore cannot mean one thing in a chat bubble and another in the
 * transcript; a surface only chooses a trust level, never its own grammar.
 *
 * Trust levels:
 *  - `chat`: other people's words. Raw HTML stays literal text — no markup
 *    passthrough. An HTML comment is the author's hidden note and shows nothing.
 *    An image stays an image only when it names a group's file (`gugu-file://`,
 *    read with the reader's own access) or a public web address (fetched for the
 *    reader without cookies or Referer, never by the page: #1536/#1734); any
 *    other image stays its literal text.
 *  - `document`: the user's own files, PR comments, extension notes. Raw HTML is
 *    parsed and then sanitized; images are rendered.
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
import { normalizeWindowsMarkdownFileLinks } from './mention-grammar';
import { remarkPandocDollarMath } from './pandoc-dollar-math';
import { remarkHtmlRenderFenceSources } from './html-render-fence';

export { hookLinkIconFallback, rehypeLinkIcons } from './link-icons';

export type MarkdownTrust = 'chat' | 'document';

export type MarkdownDialectOptions = {
  trust: MarkdownTrust;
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

// CJK sentence punctuation ends a bare URL: GFM autolinks would otherwise swallow `。` / `，` into the link.
const CJK_URL_STOPS = new Set('。．，、？！：；（）【】「」『』〈〉《》');
/**
 * Any gugu scheme as written in text — gugu-file / gugu-chat / gugu-widget, and a build's own (`gugu://session/<id>`, …).
 * Which of them is a link is parseGuguLink's call alone; no list of kinds is kept here.
 */
const GUGU_SCHEME = String.raw`gugu(?:-[a-z0-9-]+)?:\/\/`;
const BARE_URL = new RegExp(String.raw`^(https?:\/\/|mailto:|www\.|${GUGU_SCHEME})`, 'i');
/** gugu's own links as an agent writes them bare. */
const GUGU_LINK_IN_TEXT = new RegExp(String.raw`${GUGU_SCHEME}[^\s()[\]<>"'\x60]+`, 'gi');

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

/**
 * `msg:<id>` / `session:<id>` in a message's prose (guguLink.ts `parseShortRef`) is a link to that message or session,
 * as written: the pill resolves it as the reader sees it — a message in the message's own chat (a topic or DM is its
 * own chat, never its source), a session among the reader's own. A whole message id is that message's link.
 */
function remarkShortRefLinks(chatId: string) {
  return (tree: Root) => linkProse(tree, (node) => {
    const out: Array<Text | Link> = [];
    let at = 0;
    for (const match of node.value.matchAll(SHORT_REF_IN_TEXT)) {
      const ref = parseShortRef(match[0]);
      if (!ref) continue;
      if (match.index > at) out.push({ type: 'text', value: node.value.slice(at, match.index) });
      const url = ref.kind === 'msg' && !uuidPrefixRange(ref.id) ? conversationLink(chatId, ref.id) : `${ref.kind}:${ref.id}`;
      out.push({ type: 'link', url, children: [{ type: 'text', value: match[0] }] });
      at = match.index + match[0].length;
    }
    if (out.length === 0) return [node];
    if (at < node.value.length) out.push({ type: 'text', value: node.value.slice(at) });
    return out;
  });
}

function bareGuguLinks(node: Text): Array<Text | Link> {
  const out: Array<Text | Link> = [];
  let at = 0;
  for (const match of node.value.matchAll(GUGU_LINK_IN_TEXT)) {
    const chars = [...match[0]];
    const stop = chars.findIndex((ch) => CJK_URL_STOPS.has(ch));
    const url = (stop < 0 ? match[0] : chars.slice(0, stop).join('')).replace(/[.,:;!?]+$/, '');
    if (!parseGuguLink(url)) continue;
    if (match.index > at) out.push({ type: 'text', value: node.value.slice(at, match.index) });
    out.push({ type: 'link', url, children: [{ type: 'text', value: url }] });
    at = match.index + url.length;
  }
  if (out.length === 0) return [node];
  if (at < node.value.length) out.push({ type: 'text', value: node.value.slice(at) });
  return out;
}

function isBareUrl(link: Link): boolean {
  const only = link.children[0];
  return link.children.length === 1 && only?.type === 'text' && only.value === link.url && BARE_URL.test(link.url);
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
    const raw = content.slice(start, end).trim();
    const only = node.children[0];
    const href = referenceHref(only, raw);
    if (!href || (!href.toLowerCase().startsWith('gugu-chat://') && !href.toLowerCase().startsWith('gugu-widget://'))) continue;
    const target: MessageReferenceTarget | null = referenceTarget(href);
    if (!target) continue;
    blocks.push({ start, end, href, target });
    if (blocks.length === 4) break;
  }
  return { content, blocks };
}

/** The paragraph's one child as a reference href: the bare text itself, or a link written as its own URL. */
function referenceHref(only: Extract<RootContent, { type: 'paragraph' }>['children'][number] | undefined, raw: string): string | null {
  return only?.type === 'text' && only.value === raw ? raw
    : only?.type === 'link' && (raw === `<${only.url}>` || raw === only.url) ? only.url : null;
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
        const previous = children[index - 1];
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (previous?.type !== 'text' || !previous.value.endsWith('@') || start == null || end == null) return;
        let slashes = 0;
        for (let at = start - 2; at >= 0 && text[at] === '\\'; at--) slashes++;
        if (text[start - 1] === '@' && slashes % 2 === 0) {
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
    const first = tree.children[0];
    if (first?.type !== 'yaml') return;
    tree.children[0] = { type: 'code', lang: 'yaml', value: first.value, position: first.position };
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
    ...GRAMMAR,
    remarkHtmlRenderFenceSources,
    ...(options.trust === 'chat' ? [literalize] : []),
    ...(options.hardBreaks ? [remarkHardBreaks] : []),
    ...(options.messageChat ? [[remarkShortRefLinks, options.messageChat] as Pluggable] : []),
  ];
}

/** A Windows drive path (`C:\…`, `C:/…`) reads to the sanitizer as a one-letter scheme; no URL scheme is one letter. */
const DRIVE_LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].flatMap((letter) => [letter, letter.toLowerCase()]);

/**
 * GitHub's schema plus `tel:` links, `msg:` / `session:` short ids (remarkShortRefLinks), Windows drive paths (agents link files that way; the host classifies
 * and opens them) and `gugu-file:` links to a group's files (摩擦单 F10 — without it the link lost its href and
 * clicked to nothing). An image may name a group's file too (`![](gugu-file://<id>)`): an App page's markdown loads it
 * through the host (`gugu.markdown()`). Math is typeset after sanitizing, so KaTeX output is not filtered.
 */
export const MARKDOWN_SANITIZE_SCHEMA = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'tel', 'msg', 'session', 'gugu-file', 'gugu-chat', 'gugu-widget', guguLinkScheme({ tier: 'production', devLaunch: false }), guguLinkScheme({ tier: 'beta', devLaunch: false }), guguLinkScheme({ tier: undefined, devLaunch: true }), ...DRIVE_LETTERS],
    src: [...(defaultSchema.protocols?.src ?? []), 'gugu-file'],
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

/**
 * @@@no-mathml — a formula keeps its meaning for a reader without a single MathML element reaching the page.
 *
 * KaTeX adds a visually hidden `<math>` copy of every formula. Chromium loads its MathML stylesheet for the whole
 * renderer process the first time one MathML element is styled, wherever it sits, and a rule in it
 * (`mmultiscripts > mprescripts ~ :nth-child(…)`) then makes every element insertion or removal anywhere re-style the
 * full subtree of each following sibling: one formula on screen and from then on a new message re-styles the whole
 * chat (measured: the same insertion re-styles 1 element before the first `<math>` exists, 5005 after).
 *
 * What that copy was for stays, as plain HTML: the formula is `role="math"` named by its TeX source (assistive
 * technology reads the source), and the hidden span holds the source as text, so a copied selection still carries it.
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
