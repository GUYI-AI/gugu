import { fencedLineMask } from '@gugu/core/shared/markdownFences';
import type { Blockquote, Nodes, Root } from 'mdast';
import type { Processor } from 'unified';

const OPEN = /^ {0,3}<details>[ \t]*/;
const CLOSE = /^ {0,3}<\/details>$/;
const TITLE = /^<summary>([^<\r\n]+)<\/summary>(.*)$/;
const END = '</details>';

type Section = { first: number; title: string; body: number; last: number; children: Section[] };

/** Tell the incremental parser when a blank line still belongs to a disclosure. */
export function disclosureDepthChange(line: string): number {
  if (OPEN.test(line)) return line.trimEnd().endsWith(END) ? 0 : 1;
  return CLOSE.test(line.trimEnd()) ? -1 : 0;
}

function outerSectionStarts(tree: Root): Set<number> {
  // Only an actual top-level HTML block can start the outermost pair. CommonMark may
  // group two adjacent pairs in one such block. Quoted, indented and inline examples stay put.
  const starts = new Set<number>();
  for (const node of tree.children) {
    if (node.type === 'html' && node.position && node.value.startsWith('<details>')) starts.add(node.position.start.line - 1);
  }
  return starts;
}

function readOpening(lines: string[], first: number, header: string): { section: Section; compact: boolean } {
  let last = first;
  if (!header) {
    while (last + 1 < lines.length && !lines[last + 1]!.trim()) last++;
    if (/^ {0,3}<summary>/.test(lines[last + 1] ?? '')) header = lines[++last]!.trim();
  }
  const match = TITLE.exec(header);
  const title = match?.[1]?.trim() ?? '';
  const rest = match?.[2] ?? '';
  const compact = header.endsWith(END);
  const invalidBody = compact ? /<\/?(?:details|summary)\b/i.test(rest.slice(0, -END.length)) : !!rest.trim();
  return { section: { first, title: invalidBody ? '' : title, body: last + 1, last, children: [] }, compact };
}

function pairedSections(tree: Root, lines: string[], fenced: boolean[]): Section[] {
  const starts = outerSectionStarts(tree);
  const sections: Section[] = [];
  const stack: Section[] = [];
  const append = (section: Section) => (stack.at(-1)?.children ?? sections).push(section);

  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    const line = lines[i]!.trimEnd();
    if (CLOSE.test(line)) {
      const section = stack.pop();
      if (section?.title) append({ ...section, last: i });
      continue;
    }
    if (!stack.length && !starts.has(i) && sections.at(-1)?.last !== i - 1) continue;
    const open = OPEN.exec(line);
    if (!open) {
      // A malformed nested tag must not close the outer pair early or hide the text that follows.
      if (stack.length && /^ {0,3}<\/?(?:details|summary)\b/i.test(line)) stack[0]!.title = '';
      continue;
    }
    // Keep pathological nesting literal before constructing a recursive Markdown tree.
    if (stack.length >= 32) return [];
    const { section, compact } = readOpening(lines, i, line.slice(open[0].length));
    i = section.last;
    if (!section.title && stack.length) stack[0]!.title = '';
    if (!compact) stack.push(section);
    else if (section.title) append(section);
  }
  return sections;
}

/** Turn just the two fixed tags into structure before the usual chat transforms and sanitizer. */
export function remarkChatDetails(this: Processor) {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    if (!source.includes('<details>') || !source.includes(END)) return;
    const lines = source.split('\n');
    const sections = pairedSections(tree, lines, fencedLineMask(source));
    if (!sections.length) return;
    const offsets = [0];
    for (const line of lines) offsets.push(offsets.at(-1)! + line.length + 1);

    // CommonMark consumes through the next blank line, even past a closing tag.
    // Parse intervening blocks with the same grammar and keep coordinates in the original source.
    const parse = (from: number, to: number, column = 0, end = offsets[to]) => {
      const start = offsets[from]! + column;
      const part = this.parse(source.slice(start, end)) as Root;
      const place = (node: Nodes) => {
        if (node.position) for (const point of [node.position.start, node.position.end]) {
          point.line += from;
          point.column += column;
          if (point.offset !== undefined) point.offset += start;
        }
        if ('children' in node) node.children.forEach(place);
      };
      part.children.forEach(place);
      return part.children as Blockquote['children'];
    };
    const blocks = (from: number, to: number, entries: Section[]): Blockquote['children'] => {
      const result: Blockquote['children'] = [];
      for (const { first, title, last, body, children } of entries) {
        if (first > from) result.push(...parse(from, first));
        const line = lines[last]!.trimEnd();
        const end = offsets[last]! + line.length;
        const content = body > last
          ? parse(last, last, line.indexOf('</summary>') + '</summary>'.length, end - END.length)
          : blocks(body, last, children);
        result.push({
          type: 'blockquote', data: { hName: 'details' },
          position: { start: { line: first + 1, column: 1, offset: offsets[first] },
            end: { line: last + 1, column: line.length + 1, offset: end } },
          children: [{ type: 'paragraph', data: { hName: 'summary' }, children: [{ type: 'text', value: title }] }, ...content],
        });
        from = last + 1;
      }
      if (from < to) result.push(...parse(from, to));
      return result;
    };
    tree.children = blocks(0, lines.length, sections);
  };
}
