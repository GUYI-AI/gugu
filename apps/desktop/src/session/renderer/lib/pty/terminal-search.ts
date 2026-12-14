export interface TerminalSearchBufferLineLike {
  isWrapped?: boolean;
  length?: number;
  getCell?(index: number): { getChars(): string; getWidth(): number } | undefined;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

export interface TerminalSearchBufferLike {
  length: number;
  getLine(index: number): TerminalSearchBufferLineLike | undefined;
}

export interface TerminalSearchMatch {
  row: number;
  col: number;
  length: number;
}

interface PhysicalLineSegment {
  row: number;
  startIndex: number;
}

interface LogicalLine {
  text: string;
  segments: PhysicalLineSegment[];
}

function buildLogicalLines(buffer: TerminalSearchBufferLike): LogicalLine[] {
  const logicalLines: LogicalLine[] = [];
  let current: LogicalLine | null = null;

  for (let index = 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index);
    if (!line) continue;

    const text = line.translateToString(false);
    if (!current || !line.isWrapped) {
      if (current) logicalLines.push(current);
      current = { text: '', segments: [] };
    }

    current.segments.push({
      row: index,
      startIndex: current.text.length,
    });
    current.text += text;
  }

  if (current) logicalLines.push(current);

  return logicalLines;
}

function resolveMatchStart(
  segments: PhysicalLineSegment[],
  startIndex: number
): TerminalSearchMatch {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (startIndex >= segment.startIndex) {
      return {
        row: segment.row,
        col: startIndex - segment.startIndex,
        length: 0,
      };
    }
  }

  return {
    row: segments[0].row,
    col: 0,
    length: 0,
  };
}

// Map normalized text offsets to physical cells only for matching non-ASCII lines.
// A wide cell spans two columns; a combining sequence can occupy just one.
function searchCells(buffer: TerminalSearchBufferLike, line: LogicalLine, normalized: string) {
  if (!/\P{ASCII}/u.test(line.text)) return;
  const cells: { row: number; col: number; start: number; end: number }[] = [];
  const foldedLengthChanged = normalized.length !== line.text.length;
  let offset = 0;
  for (const { row } of line.segments) {
    const physical = buffer.getLine(row);
    if (!physical?.getCell || !physical.length) return;
    for (let col = 0; col < physical.length; col += 1) {
      const cell = physical.getCell(col);
      if (!cell || cell.getWidth() === 0) continue;
      const span = { row, col, start: offset, end: offset + cell.getWidth() };
      const chars = cell.getChars() || ' ';
      const units = foldedLengthChanged ? chars.toLocaleLowerCase().length : chars.length;
      for (let i = 0; i < units; i += 1) cells.push(span);
      offset = span.end;
    }
  }
  return cells;
}

export function collectTerminalSearchMatches(
  buffer: TerminalSearchBufferLike,
  query: string
): TerminalSearchMatch[] {
  if (!query) return [];

  const normalizedQuery = query.toLocaleLowerCase();
  if (!normalizedQuery) return [];

  const matches: TerminalSearchMatch[] = [];
  const logicalLines = buildLogicalLines(buffer);

  for (const logicalLine of logicalLines) {
    const haystack = logicalLine.text.toLocaleLowerCase();
    let matchIndex = haystack.indexOf(normalizedQuery);
    if (matchIndex === -1) continue;
    const cells = searchCells(buffer, logicalLine, haystack);

    while (matchIndex !== -1) {
      const next = matchIndex + normalizedQuery.length;
      const first = cells?.[matchIndex];
      const last = cells?.[next - 1];
      if (first && last) {
        matches.push({ row: first.row, col: first.col, length: last.end - first.start });
      } else {
        const start = resolveMatchStart(logicalLine.segments, matchIndex);
        matches.push({ ...start, length: query.length });
      }
      matchIndex = haystack.indexOf(normalizedQuery, next);
    }
  }

  return matches;
}

function compareMatchPosition(left: TerminalSearchMatch, right: TerminalSearchMatch): number {
  if (left.row !== right.row) return left.row - right.row;
  if (left.col !== right.col) return left.col - right.col;
  return left.length - right.length;
}

function findExactCurrentMatchIndex(
  matches: TerminalSearchMatch[],
  currentMatch: TerminalSearchMatch | null
): number {
  if (!currentMatch) return -1;

  return matches.findIndex(
    (candidate) =>
      candidate.row === currentMatch.row &&
      candidate.col === currentMatch.col &&
      candidate.length === currentMatch.length
  );
}

export function getNextTerminalSearchIndex(
  matches: TerminalSearchMatch[],
  currentMatch: TerminalSearchMatch | null,
  direction: 'next' | 'prev'
): number {
  if (matches.length === 0) return -1;

  const currentMatchIndex = findExactCurrentMatchIndex(matches, currentMatch);
  if (currentMatchIndex === -1 && currentMatch) {
    if (direction === 'prev') {
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        if (compareMatchPosition(matches[index], currentMatch) < 0) {
          return index;
        }
      }
      return matches.length - 1;
    }

    const nextIndex = matches.findIndex(
      (candidate) => compareMatchPosition(candidate, currentMatch) > 0
    );
    return nextIndex === -1 ? 0 : nextIndex;
  }

  if (currentMatchIndex === -1) {
    return direction === 'prev' ? matches.length - 1 : 0;
  }

  if (direction === 'prev') {
    return currentMatchIndex === 0 ? matches.length - 1 : currentMatchIndex - 1;
  }

  return currentMatchIndex === matches.length - 1 ? 0 : currentMatchIndex + 1;
}
