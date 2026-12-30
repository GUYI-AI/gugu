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

// Parse one Markdown document so a link or footnote can use a definition on either
// side of a disclosure. Only the breaks at our own line numbers stand for tags.
function disclosureDocument(lines: string[], sections: Section[]) {
  const text: string[] = [];
  const origins: { line: number; column: number }[] = [];
  const boundaries = new Map<number, Section | 'close'>();
  const boundary = (tag: Section | 'close') => {
    text.push('', '***', '');
    boundaries.set(text.length - 1, tag);
  };
  const append = (line: number, column = 0, value = lines[line]!) => {
    text.push(value);
    origins[text.length] = { line, column };
  };
  const write = (from: number, to: number, entries: Section[]) => {
    for (const section of entries) {
      const { first, body, last, children } = section;
      while (from < first) append(from++);
      boundary(section);
      if (body > last) {
        const line = lines[last]!.trimEnd();
        const column = line.indexOf('</summary>') + '</summary>'.length;
        append(last, column, line.slice(column, -END.length));
      } else {
        write(body, last, children);
      }
      boundary('close');
      from = last + 1;
    }
    while (from < to) append(from++);
  };
  write(0, lines.length, sections);
  return { source: text.join('\n'), origins, boundaries };
}

/** Turn just the two fixed tags into structure before the usual chat transforms and sanitizer. */
export function remarkChatDetails(this: Processor) {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    if (!source.includes('<details>') || !source.includes(END)) return;
    const lines = source.split(/\r\n?|\n/);
    const sections = pairedSections(tree, lines, fencedLineMask(lines.join('\n')));
    if (!sections.length) return;
    const offsets = [0];
    for (const end of source.matchAll(/\r\n?|\n/g)) offsets.push(end.index + end[0].length);

    const doc = disclosureDocument(lines, sections);
    const parsed = this.parse(doc.source) as Root;
    const place = (node: Nodes) => {
      if (node.position) for (const point of [node.position.start, node.position.end]) {
        const origin = doc.origins[point.line];
        if (!origin) continue;
        point.line = origin.line + 1;
        point.column += origin.column;
        point.offset = offsets[origin.line]! + point.column - 1;
      }
      if ('children' in node) node.children.forEach(place);
    };

    const result: Blockquote['children'] = [];
    const stack = [result];
    for (const node of parsed.children as Blockquote['children']) {
      const line = node.position?.start.line;
      const tag = node.type === 'thematicBreak' && line && doc.boundaries.get(line);
      const parent = stack.at(-1)!;
      if (!tag) {
        place(node);
        parent.push(node);
        continue;
      }
      doc.boundaries.delete(line);
      if (tag === 'close') {
        if (stack.length === 1) return;
        stack.pop();
        continue;
      }
      const { first, title, last } = tag;
      const length = lines[last]!.trimEnd().length;
      const children: Blockquote['children'] = [
        { type: 'paragraph', data: { hName: 'summary' }, children: [{ type: 'text', value: title }] },
      ];
      parent.push({
        type: 'blockquote', data: { hName: 'details' }, children,
        position: { start: { line: first + 1, column: 1, offset: offsets[first] },
          end: { line: last + 1, column: length + 1, offset: offsets[last]! + length } },
      });
      stack.push(children);
    }
    // If another Markdown construct swallowed a boundary, leave the original text readable.
    if (!doc.boundaries.size) tree.children = result;
  };
}
