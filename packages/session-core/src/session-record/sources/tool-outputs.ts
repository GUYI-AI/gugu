/**
 * A settled tool's large output stays in the session record (crash fix 3.4): the display file keeps where the line
 * that produced it is, and the output is read back from that line when its card is opened. Small outputs stay inline:
 * the transcript draws receipts, video and transcription tiles from them without opening anything.
 */
import { matchesHeld, type HeldOutput, type ToolOutputRecord } from '../../acp/models/turns/tool-calls';
import type { NormalizedEvent } from '../../acp/reducer/normalized-event';
import type { RecordEntry } from '../contract';
import { elidedBytes } from './picture-elider';
import { readRecordBytes, recordReadable } from './record-images';

/**
 * An output field larger than this (UTF-8 bytes) leaves the display file. On three display files of 207, 179 and
 * 69 MB (12-04), outputs above 2 KB were 44–45% of each file; every output would have been 48–49%.
 */
export const TOOL_OUTPUT_INLINE_BYTES = 2048;
const PROBE_CHARS = 32;

/** A copy that does not keep its parent string alive (V8 slices share the parent's storage). */
const detached = (text: string) => Array.from(text).join('');

/** The check kept for an output field that leaves the display file; undefined when it stays inline. */
export function heldOutput(text: string | null | undefined): HeldOutput | undefined {
  if (text == null || Buffer.byteLength(text, 'utf8') <= TOOL_OUTPUT_INLINE_BYTES) return undefined;
  return { chars: text.length, head: detached(text.slice(0, PROBE_CHARS)), tail: detached(text.slice(-PROBE_CHARS)) };
}

/**
 * Notes where each large tool output of a primary-record line is. A line that had pictures elided (its text here is
 * shorter than on disk) or that the record cannot be read back at is skipped: its outputs stay inline.
 */
export function locateToolOutputs(entries: RecordEntry[], line: string, lineStart: number, path: string): void {
  let bytes: number | undefined;
  for (const entry of entries) {
    const event = entry.event;
    if (event?.kind !== 'tool_update') continue;
    const outputText = heldOutput(event.outputText), rawOutput = heldOutput(event.rawOutput);
    if (!outputText && !rawOutput) continue;
    if (bytes === undefined) {
      if (elidedBytes(line, lineStart) > 0) return;
      bytes = Buffer.byteLength(line, 'utf8');
      if (!recordReadable(path, lineStart, bytes)) return;
    }
    entry.outputOrigin = { start: lineStart, bytes, ...(outputText ? { outputText } : {}), ...(rawOutput ? { rawOutput } : {}) };
  }
}

export type ToolOutputDecoder = (record: Record<string, unknown>) => NormalizedEvent[];
export type ToolOutputText = { outputText?: string; rawOutput?: string };

/**
 * Reads a held output back from its line. Null when the line is not there any more or no longer gives the same text:
 * the record was replaced or rewritten. The caller checks the record's identity before.
 */
export async function readToolOutput(path: string, record: ToolOutputRecord, toolCallId: string,
  decode: ToolOutputDecoder): Promise<ToolOutputText | null> {
  const bytes = await readRecordBytes(path, record.start, record.bytes);
  if (!bytes) return null;
  let line: unknown;
  try { line = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  if (!line || typeof line !== 'object' || Array.isArray(line)) return null;
  const event = decode(line as Record<string, unknown>).find(one => one.kind === 'tool_update' && one.toolCallId === toolCallId);
  if (event?.kind !== 'tool_update') return null;
  const outputText = event.outputText ?? undefined, rawOutput = event.rawOutput ?? undefined;
  if (record.outputText && !matchesHeld(outputText, record.outputText)) return null;
  if (record.rawOutput && !matchesHeld(rawOutput, record.rawOutput)) return null;
  return { ...(record.outputText ? { outputText } : {}), ...(record.rawOutput ? { rawOutput } : {}) };
}
