import type { SessionPatch } from '../acp/session-protocol';

/**
 * Myers shortest edit script over two string arrays, in linear space (the
 * paper's "middle snake" divide and conquer, §4b). Returns the operations that
 * turn `a` into `b`:
 *   'keep'   — line is equal (context)
 *   'insert' — line exists in `b` only (add)
 *   'delete' — line exists in `a` only (remove)
 *
 * @@@linear-space-myers — keeping a copy of the frontier for every edit step
 * (the textbook backtrack) costs edit-distance × total-lines memory: one
 * 4,000-line rewrite allocated ~1 GB and blocked the renderer ~4 s, and every
 * reseed of a transcript page recomputed it. Here only two frontiers live.
 */
type EditOp = { op: 'keep' | 'insert' | 'delete'; aIdx: number; bIdx: number };

type Snake = { x: number; y: number; u: number; v: number };
type DiffFrontiers = { forward: Int32Array; backward: Int32Array };

// The furthest-reaching paths from both corners meet on one snake of a shortest script.
function middleSnake(a: string[], b: string[], { forward, backward }: DiffFrontiers, aLo: number, aHi: number, bLo: number, bHi: number): Snake {
  const n = aHi - aLo;
  const m = bHi - bLo;
  const delta = n - m;
  const odd = (delta & 1) !== 0;
  const off = n + m + 1;
  forward[off + 1] = backward[off + 1] = 0;

  // A negative opposite depth disables the overlap test on this half of the wave.
  const extend = (d: number, oppositeDepth: number, front: Int32Array, other: Int32Array, matches: (x: number, y: number) => boolean): Snake | undefined => {
    for (let k = -d; k <= d; k += 2) {
      const diagonal = off + k;
      const start = k === -d || (k !== d && front[diagonal - 1]! < front[diagonal + 1]!) ? front[diagonal + 1]! : front[diagonal - 1]! + 1;
      let x = start;
      let y = start - k;
      while (x < n && y < m && matches(x, y)) { x++; y++; }
      front[diagonal] = x;
      const opposite = delta - k;
      if (Math.abs(opposite) <= oppositeDepth && x + other[off + opposite]! >= n) return { x: start, y: start - k, u: x, v: y };
    }
    return undefined;
  };

  const fromStart = (x: number, y: number) => a[aLo + x] === b[bLo + y];
  const fromEnd = (x: number, y: number) => a[aHi - 1 - x] === b[bHi - 1 - y];
  for (let d = 0; d <= Math.ceil((n + m) / 2); d++) {
    const head = extend(d, odd ? d - 1 : -1, forward, backward, fromStart);
    if (head) return head;
    const tail = extend(d, odd ? -1 : d, backward, forward, fromEnd);
    if (tail) return { x: n - tail.u, y: m - tail.v, u: n - tail.x, v: m - tail.y };
  }
  throw new Error('myersDiff: paths never met');
}

function myersDiff(a: string[], b: string[]): EditOp[] {
  const ops: EditOp[] = [];
  const size = 2 * (a.length + b.length) + 4;
  const frontiers = { forward: new Int32Array(size), backward: new Int32Array(size) };

  const solve = (aLo: number, aHi: number, bLo: number, bHi: number): void => {
    // Equal ends are kept as they are; after trimming them, one side empty
    // means the rest is pure insertion or deletion.
    let head = 0;
    while (aLo + head < aHi && bLo + head < bHi && a[aLo + head] === b[bLo + head]) head++;
    let tail = 0;
    while (aHi - tail > aLo + head && bHi - tail > bLo + head && a[aHi - 1 - tail] === b[bHi - 1 - tail]) tail++;
    for (let i = 0; i < head; i++) ops.push({ op: 'keep', aIdx: aLo + i, bIdx: bLo + i });
    const aMid = aLo + head;
    const bMid = bLo + head;
    const aEnd = aHi - tail;
    const bEnd = bHi - tail;
    if (aMid === aEnd) for (let j = bMid; j < bEnd; j++) ops.push({ op: 'insert', aIdx: aMid, bIdx: j });
    else if (bMid === bEnd) for (let i = aMid; i < aEnd; i++) ops.push({ op: 'delete', aIdx: i, bIdx: bMid });
    else {
      const snake = middleSnake(a, b, frontiers, aMid, aEnd, bMid, bEnd);
      solve(aMid, aMid + snake.x, bMid, bMid + snake.y);
      for (let i = snake.x; i < snake.u; i++) ops.push({ op: 'keep', aIdx: aMid + i, bIdx: bMid + snake.y + (i - snake.x) });
      solve(aMid + snake.u, aEnd, bMid + snake.v, bEnd);
    }
    for (let i = tail; i > 0; i--) ops.push({ op: 'keep', aIdx: aHi - i, bIdx: bHi - i });
  };

  solve(0, a.length, 0, b.length);
  return ops;
}

/** Encode supplied bytes as one located file or an explicitly unlocated fragment. */
export function textFilePatch(path: string, before: string | null, after: string | null, scope: SessionPatch['scope'] = 'fragment'): SessionPatch & { type: 'diff' } {
  const lines = (value: string | null): string[] => value?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const aLines = lines(before);
  const bLines = lines(after);
  const a = JSON.stringify('a/' + path);
  const b = JSON.stringify('b/' + path);
  const body: string[] = [];
  for (const op of myersDiff(aLines, bLines)) {
    const line = op.op === 'insert' ? bLines[op.bIdx]! : aLines[op.aIdx]!;
    body.push((op.op === 'insert' ? '+' : op.op === 'delete' ? '-' : ' ') + (line.endsWith('\n') ? line.slice(0, -1) : line));
    if (!line.endsWith('\n')) body.push('\\ No newline at end of file');
  }
  const operation = before === null ? 'add' : after === null ? 'delete' : 'modify';
  const mode = operation === 'add' ? 'new file mode 100644\n' : operation === 'delete' ? 'deleted file mode 100644\n' : '';
  return {
    type: 'diff', changes: [{ operation, path }], scope: before === null || after === null ? 'file' : scope,
    patch: { format: 'git_patch', text: `diff --git ${a} ${b}\n${mode}--- ${before === null ? '/dev/null' : a}\n+++ ${after === null ? '/dev/null' : b}\n${body.length ? `@@ -${aLines.length ? 1 : 0},${aLines.length} +${bLines.length ? 1 : 0},${bLines.length} @@\n${body.join('\n')}\n` : ''}` },
  };
}
