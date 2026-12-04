import { createHash, randomUUID } from 'node:crypto';
import { open, rename, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DISPLAY_SEGMENT_FORMAT,
  DISPLAY_SEGMENT_BYTES,
  type DisplayLocation,
  type DisplaySegment,
  type DisplaySegmentWrite,
  type DisplayTurn,
} from '@gugu/session-core/session-record/display-contract';

export type StoredTurn = DisplayLocation & { sha256: string; file: string };
export type WrittenSegment = { segment: DisplaySegment; rows: readonly StoredTurn[] };

export class DisplaySegmentReadError extends Error {
  constructor(readonly segment: number, readonly generation: number, cause: unknown, readonly upgrade?: true) {
    super(`Cannot read session display segment ${segment} (generation ${generation})`, { cause });
    this.name = 'DisplaySegmentReadError';
  }
}

type Item = DisplayTurn['turn']['items'][number];
type Message = Extract<Item, { kind: 'message' }>;
type CompactMessage = Omit<Message, 'content'> & { content: 0 | 1 };
type CompactTurn = Omit<DisplayTurn, 'turn'> & {
  turn: Omit<DisplayTurn['turn'], 'items'> & { items: (Item | CompactMessage)[] };
};

function compactRow(entry: DisplayTurn): { json: string; omittedBytes: number } {
  let omittedBytes = 0;
  const items = entry.turn.items.map((item): Item | CompactMessage => {
    if (item.kind !== 'message' || item.content?.length !== 1) return item;
    const [part] = item.content;
    if (part.type !== 'text' || part.text !== item.text) return item;
    const [first, second, extra] = Object.keys(part);
    if (extra !== undefined || !((first === 'type' && second === 'text') || (first === 'text' && second === 'type'))) return item;
    omittedBytes += Buffer.byteLength(JSON.stringify(item.content)) - 1;
    return { ...item, content: first === 'type' ? 0 : 1 };
  });
  const turn = omittedBytes ? { ...entry.turn, items } : entry.turn;
  return { json: JSON.stringify({ ...entry, turn, format: 3 }) + '\n', omittedBytes };
}

function expandItem(item: Item | CompactMessage): Item {
  if (item.kind !== 'message' || (item.content !== 0 && item.content !== 1)) return item as Item;
  if (typeof item.text !== 'string') throw new Error('Invalid compact display message');
  const { text } = item;
  return { ...item, content: [item.content === 0 ? { type: 'text', text } : { text, type: 'text' }] };
}

const segmentDecoders = new Map<number, (json: unknown) => DisplayTurn>([
  [1, json => json as DisplayTurn],
  [2, json => {
    const { format, ...entry } = json as DisplayTurn & { format: number };
    if (format !== 2) throw new Error('Invalid v2 display row');
    return entry;
  }],
  [3, json => {
    const { format, ...entry } = json as CompactTurn & { format: number };
    if (format !== 3) throw new Error('Invalid v3 display row');
    return { ...entry, turn: { ...entry.turn, items: entry.turn.items.map(expandItem) } };
  }],
]);

export function requireDisplaySegmentFormat(format: number): void {
  if (!segmentDecoders.has(format)) throw new Error(`Unsupported display segment format ${format}`);
}

export function encodeDisplayTurn(entry: DisplayTurn, format: number = DISPLAY_SEGMENT_FORMAT): string {
  if (format === 3) return compactRow(entry).json;
  requireDisplaySegmentFormat(format);
  return JSON.stringify(format === 1 ? entry : { ...entry, format }) + '\n';
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

type EncodedTurn = { row: Buffer; logicalBytes: number; sha256?: string };
// A kept row is never changed in place, and every commit rewrites the open segment: encode each row object once.
const encodedTurns = new WeakMap<DisplayTurn, EncodedTurn>();
const itemBytes = new WeakMap<Item, number>();

function encodedTurn(entry: DisplayTurn): EncodedTurn {
  let encoded = encodedTurns.get(entry);
  if (!encoded) {
    const { json, omittedBytes } = compactRow(entry);
    const row = Buffer.from(json);
    encoded = { row, logicalBytes: row.length + omittedBytes };
    encodedTurns.set(entry, encoded);
  }
  return encoded;
}

// Splitting follows the original expanded byte budget even when a message stores one text copy. An open turn is
// measured at every block; its unchanged items keep their objects, so only new or changed items are serialized.
export function displayTurnLogicalBytes(entry: DisplayTurn): number {
  const { items } = entry.turn;
  let bytes = Buffer.byteLength(encodeDisplayTurn({ ...entry, turn: { ...entry.turn, items: [] } }, 2)) + Math.max(0, items.length - 1);
  for (const item of items) {
    let size = itemBytes.get(item);
    if (size === undefined) itemBytes.set(item, size = Buffer.byteLength(JSON.stringify(item)));
    bytes += size;
  }
  return bytes;
}
const WRITE_BATCH_BYTES = 1024 * 1024;

export async function writeDisplaySegment(
  directory: string,
  generation: number,
  input: DisplaySegmentWrite,
  expected?: Pick<DisplaySegment, 'format' | 'sha256'>,
): Promise<WrittenSegment> {
  const turns = [...input.turns].sort((a, b) => a.turn.seq - b.turn.seq);
  const first = turns[0]?.turn, last = turns.at(-1)?.turn;
  if (!first || !last) throw new Error('A display segment must contain a turn');
  const file = `s${input.number}-g${generation}-${randomUUID()}.jsonl`;
  const target = join(directory, file), temporary = target + '.tmp';
  const handle = await open(temporary, 'wx', 0o600);
  const digest = createHash('sha256');
  const originalFormat = expected?.format ?? DISPLAY_SEGMENT_FORMAT;
  const originalDigest = originalFormat !== DISPLAY_SEGMENT_FORMAT ? createHash('sha256') : undefined;
  const rows: StoredTurn[] = [];
  let bytes = 0, logicalBytes = 0;
  let checksum: string;
  let batch: Buffer[] = [], batchBytes = 0;
  const flush = async () => {
    if (!batchBytes) return;
    await handle.writeFile(batch.length === 1 ? batch[0]! : Buffer.concat(batch, batchBytes));
    batch = []; batchBytes = 0;
  };
  try {
    try {
      for (const entry of turns) {
        const encoded = encodedTurn(entry);
        const { row, logicalBytes: expanded } = encoded;
        // The bound is on a segment's target, never a reason to split a single large turn.
        if (expanded > DISPLAY_SEGMENT_BYTES && turns.length !== 1) {
          throw new Error('An oversized display turn must have its own segment');
        }
        if (batchBytes + row.length > WRITE_BATCH_BYTES) await flush();
        if (row.length >= WRITE_BATCH_BYTES) await handle.writeFile(row);
        else { batch.push(row); batchBytes += row.length; }
        digest.update(row);
        originalDigest?.update(encodeDisplayTurn(entry, originalFormat));
        logicalBytes += expanded;
        rows.push({ generation, segment: input.number, turnId: entry.turn.id, seq: entry.turn.seq,
          offset: bytes, bytes: row.length, sha256: encoded.sha256 ??= sha256(row), file });
        bytes += row.length;
      }
      await flush();
      if ((await handle.stat()).size !== bytes) throw new Error('Incomplete display segment write');
      await handle.sync();
    } finally {
      await handle.close();
    }
    checksum = digest.digest('hex');
    if (expected && (originalDigest?.digest('hex') ?? checksum) !== expected.sha256) {
      throw new Error('A display repair did not reproduce the original segment');
    }
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return {
    segment: {
      number: input.number, generation, format: DISPLAY_SEGMENT_FORMAT, file, sealed: input.sealed, bytes, sha256: checksum,
      ...(logicalBytes !== bytes ? { logicalBytes } : {}),
      firstTurnId: first.id, lastTurnId: last.id, firstSeq: first.seq, lastSeq: last.seq,
      firstAt: first.startedAt ?? null, lastAt: last.startedAt ?? null,
      from: input.from, to: input.to,
    },
    rows,
  };
}

export async function syncDisplayDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function readDisplayTurns(directory: string, rows: readonly StoredTurn[], format: number,
  recover?: (failure: DisplaySegmentReadError, row: StoredTurn) => Promise<StoredTurn | undefined>): Promise<DisplayTurn[]> {
  const decode = segmentDecoders.get(format);
  if (!decode) throw new Error(`Unsupported display segment format ${format}`);
  const turns: DisplayTurn[] = [];
  let handle: FileHandle | undefined;
  let file: string | undefined;
  const load = async (row: StoredTurn) => {
    if (row.file !== file) {
      await handle?.close();
      handle = undefined;
      file = undefined;
      const path = row.file;
      if (!/^s[0-9]+-g[0-9]+-[0-9a-f-]+\.jsonl$/.test(path)) throw new Error('Invalid display segment path');
      handle = await open(join(directory, path), 'r');
      file = row.file;
    }
    return readLine(handle!, row, decode);
  };
  try {
    for (const row of rows) {
      try {
        turns.push(await load(row));
      } catch (error) {
        const failure = new DisplaySegmentReadError(row.segment, row.generation, error);
        const replacement = await recover?.(failure, row);
        if (!replacement) throw failure;
        turns.push(await load(replacement).catch(cause => { throw new DisplaySegmentReadError(row.segment, row.generation, cause); }));
      }
    }
  } finally {
    await handle?.close();
  }
  return turns;
}

async function readLine(handle: FileHandle, row: StoredTurn, decode: (json: unknown) => DisplayTurn): Promise<DisplayTurn> {
  // The index provides the only bytes needed for a point lookup or a visible page.
  const buffer = Buffer.allocUnsafe(row.bytes);
  let done = 0;
  while (done < buffer.length) {
    const { bytesRead } = await handle.read(buffer, done, buffer.length - done, row.offset + done);
    if (!bytesRead) throw new Error('Truncated display segment row');
    done += bytesRead;
  }
  if (sha256(buffer) !== row.sha256) throw new Error('Display segment row checksum mismatch');
  const entry = decode(JSON.parse(buffer.toString('utf8')));
  if (entry.turn.id !== row.turnId || entry.turn.seq !== row.seq) throw new Error('Display segment row identity mismatch');
  return entry;
}
