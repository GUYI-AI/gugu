import { fencedLineMask } from '@gugu/core/shared/markdownFences'
import { linkPillReferences, type LinkPillReference } from '@gugu/session-shared/markdown/dialect'

export type PreviewLinkName = (link: LinkPillReference) => string

const INLINE_CODE = /((`+)(?!`)[^\n]*?\2(?!`))/

/**
 * Markdown as one line of plain text, for previews (chat list rows and the notifications built from them).
 * Inline code stays exactly as written: it is literal text, and a reference inside it is not a reference.
 * Previews arrive cut at a length limit, so a marker can lose its partner (`**10/27 全天复盘** **凌晨…`);
 * leftover markers outside code are dropped too, not just matched pairs.
 */
export function markdownPlainText(text: string, { chartLabel, resolveLink, chatId }: { chartLabel?: string; resolveLink?: PreviewLinkName; chatId?: string } = {}): string {
  if (resolveLink && /gugu-/i.test(text)) text = linkPillReferences(text, chatId).reduceRight((source, ref) => {
    const before = source.slice(0, ref.start)
    if (/\]\([ \t]*<?$/.test(before)) return source // Cut destination: let replaceInlineLinks keep the supplied label.
    return before + Array.from(resolveLink(ref), char => `&#${char.codePointAt(0)};`).join('') + source.slice(ref.end)
  }, text)
  return withoutTableSyntax(withoutFencedBlocks(text.replace(/\r\n?/g, '\n'), chartLabel))
    .split(INLINE_CODE)
    .filter((_, index) => index % 3 !== 2)
    .map((part, index) => (index % 2 === 1 ? part : plainSegment(part)))
    .join('')
    .replace(/\s*\n+\s*/g, ' ')
    .trim()
}

/** The first line of code inside a fenced block, trimmed, for text that is only code; empty when there is none. */
export function firstFencedLine(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const mask = fencedLineMask(lines.join('\n'))
  return lines.find((line, index) => mask[index] && line.trim() && !/^ {0,3}(`{3,}|~{3,})/.test(line))?.trim() ?? ''
}

const JOINED_PAGE = /^(`{3,}|~{3,})(html-render(?: height=\d+)?) +(<[^\n]*)$/gim

/** A fence that draws is what it says: an html-render page the words on it, one without words and a diagram `chartLabel`. */
function withoutFencedBlocks(text: string, chartLabel?: string): string {
  // A preview with its lines joined (a delivered quote's) still opens its page: give the fence its lines back.
  const lines = text.replace(JOINED_PAGE, (_, fence: string, info: string, rest: string) => {
    const end = rest.indexOf(fence)
    return end < 0 ? `${fence}${info}\n${rest}` : `${fence}${info}\n${rest.slice(0, end)}\n${fence}\n${rest.slice(end + fence.length)}`
  }).split('\n')
  const drawn = new Map<number, string>();
  const mask = fencedLineMask(lines.join('\n'), (index, info) => {
    const kind = /^(html-render|mermaid|svg)(?:\s|$)/i.exec(info.trimStart())?.[1]?.toLowerCase()
    if (!kind) return
    const shown = (kind === 'html-render' && pageWords(fenceBody(lines, index))) || chartLabel
    if (shown) drawn.set(index, shown);
  });
  return lines.flatMap((line, index) => drawn.has(index) ? [drawn.get(index)!] : mask[index] ? [] : [line]).join('\n');
}

/** The lines inside the fence opened at `open`, to its end or to where the text was cut. */
function fenceBody(lines: readonly string[], open: number): string {
  const fence = /`{3,}|~{3,}/.exec(lines[open]!)![0]
  const close = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`)
  const end = lines.findIndex((line, index) => index > open && close.test(line))
  return lines.slice(open + 1, end < 0 ? undefined : end).join('\n')
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** The words a page shows, written as character references so that none of them is read as Markdown. A cut page too. */
function pageWords(html: string): string {
  const words = html
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[/!]?[a-z](?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^'">])*(?:>|$)/gi, ' ')
    .replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (entity, name: string | undefined, decimal?: string, hex?: string) => {
      if (name) return ENTITIES[name.toLowerCase()]!
      const point = decimal ? Number(decimal) : parseInt(hex!, 16)
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity
    })
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(words, char => `&#${char.codePointAt(0)};`).join('')
}

/**
 * A table is its cells here: the rows around a delimiter line, and lines written as rows (`| a | b |`) for a cut preview
 * that lost its delimiter. Any other pipe is the writer's (`|x| = 1`), and inline code keeps its own.
 */
function withoutTableSyntax(text: string): string {
  const lines = text.split('\n')
  const delimiter = lines.map(line => line.includes('|') && /^[\s|:-]*-[\s|:-]*$/.test(line))
  const row = lines.map(line => /^\s*\| .* \| .* \|\s*$/.test(line))
  delimiter.forEach((found, at) => {
    if (!found) return
    if (lines[at - 1]?.includes('|')) row[at - 1] = true
    for (let below = at + 1; lines[below]?.includes('|'); below++) row[below] = true
  })
  if (row[1] && /\s\|\s*$/.test(lines[0]!)) row[0] = true // the cut left the end of a row above the rest
  return lines.flatMap((line, at) => delimiter[at] ? [] : !row[at] ? [line] : [line.split(INLINE_CODE)
    .map((part, index) => index % 3 === 0 ? part.replace(/(?<!\\)\|/g, ' ').replace(/ {2,}/g, ' ') : index % 3 === 1 ? part : '')
    .join('').trim()]).join('\n')
}

function replaceInlineLinks(text: string): string {
  const pattern = /(!?)\[([^\]\n]*)\]\(/g;
  let result = '';
  let copied = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index < copied) continue;
    const start = match.index + match[0].length;
    // Parentheses in <...> belong to the destination, not to the link's outer pair.
    const angled = /^[ \t]*<[^>\n]*>?/.exec(text.slice(start))?.[0];
    let end = start + (angled?.length ?? 0);
    // A cut <... ends at the line break; a ')' in the next paragraph is ordinary text.
    let depth = angled && !angled.endsWith('>') ? 0 : 1;
    let quote: string | null = null;
    for (; end < text.length && depth > 0; end += 1) {
      if (quote) {
        if (text[end] === quote) quote = null;
        continue;
      }
      if ((text[end] === '"' || text[end] === "'") && /\s/.test(text[end - 1]!)) { quote = text[end]!; continue; }
      if (text[end] === '(') depth += 1;
      else if (text[end] === ')') depth -= 1;
    }
    result += text.slice(copied, match.index) + (match[1] ? '' : match[2]);
    // If the preview cuts off the closer (or the source never had one), consume only the destination.
    // Angle-bracket destinations may contain spaces; a bare destination ends at the first whitespace.
    copied = depth === 0 ? end : start + (angled ?? /^[ \t]*\S*/.exec(text.slice(start))![0]).length;
  }
  return result + text.slice(copied);
}

function plainSegment(text: string): string {
  const literals: string[] = [];
  let marker = '\uE000';
  while (text.includes(marker)) marker += '\uE000';
  // A backslash escape and a numeric character reference (`&#91;`, markdownLiteral) both stand for the bare character.
  const escaped = text.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|&#(\d{1,7}|[xX][0-9a-fA-F]{1,6});/g, (_, char: string | undefined, code: string | undefined) => {
    const point = char === undefined ? (code![0] === 'x' || code![0] === 'X' ? parseInt(code!.slice(1), 16) : Number(code)) : null;
    literals.push(char ?? String.fromCodePoint(point === 0 || point! > 0x10ffff || (point! >= 0xd800 && point! <= 0xdfff) ? 0xfffd : point!));
    return `${marker}${literals.length - 1}${marker}`;
  });
  return replaceInlineLinks(escaped)
    .replace(/(?<!\$)\$(?![\s$])([^$\n]*?\S)\$(?![\d$])/g, '$1')
    .replace(/<([a-z][a-z\d+.-]{1,31}:[^<>\s]*|[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d](?:[a-z\d.-]*[a-z\d])?)>/gi, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]+#+[ \t]*$/gm, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\](?:\s+|$))?/gm, '')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(?<![\w*])(\*|_)(?=\S)([^*_\n]*?\S)\1(?![\w*])/g, '$2')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/\*\*|__|~~/g, '')
    .replace(new RegExp(`${marker}(\\d+)${marker}`, 'g'), (_, index: string) => literals[Number(index)])
}
