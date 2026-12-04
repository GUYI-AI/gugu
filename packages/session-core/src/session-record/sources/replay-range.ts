export type NativeReplayFile = { path: string; ino: number; end: number };

/** Clip a committed, ordered file chain to the turn start. The caller owns the committed end of each file. */
export function boundedReplaySpans(files: readonly NativeReplayFile[], firstPath: string, offset: number, maxBytes: number) {
  const first = files.findIndex(file => file.path === firstPath);
  if (first < 0 || !Number.isSafeInteger(offset) || offset < 0 || offset > files[first].end) {
    throw new Error('The turn start lies outside the committed native record range');
  }
  const spans = files.slice(first).map((file, index) => ({ ...file, start: index === 0 ? offset : 0 }));
  let remaining = maxBytes;
  for (const span of spans) {
    if (!Number.isSafeInteger(span.end) || span.end < span.start) throw new Error('Invalid committed native record range');
    remaining -= span.end - span.start;
    if (remaining < 0) throw new Error('The committed native record range exceeds the display repair budget');
  }
  if (remaining === maxBytes) throw new Error('The committed native replay range is empty');
  return spans.filter(span => span.end > span.start);
}
