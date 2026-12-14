import { deliverySourceIds, matchesDeliveryIdentity, type NativeInputEvidence } from '@gugu/core/local/agent/deliveryIdentity';
import { basename } from 'node:path';
import { readClaudeRecord } from '@gugu/core/local/agent/transcriptSources/claudeCode';
import { readCodexRecord } from '@gugu/core/local/agent/transcriptSources/codex';
import type { SessionRecordLocator } from './contract';
import { resolveSessionFile } from './sources/claude-jsonl';
import { resolveRolloutFile } from './sources/codex-jsonl';
import { readOpenCodeUserInputs } from './sources/opencode-sqlite';
import { parseJson } from './sources/shared';
import { readBytePage } from './window-cache/byte-page';
import { openWindowByteSource } from './window-cache/file-source';
import { createWindowBudget, WindowBudgetExceeded } from './window-cache/read-budget';
import type { BytePageResult, WindowBudget, WindowByteSource } from './window-cache/types';

type Input = { id: string; text: string };
type TailReadOptions = { budget?: WindowBudget; signal?: AbortSignal };
type TailEvidence = { messages: Input[]; identityProven: boolean; reason: string | null };
export type NativeInputTail = { find(input: Input): NativeInputEvidence };
const incomplete = (reason: string, detail?: string): NativeInputTail => ({ find: () => ({ state: 'incomplete', reason, ...(detail ? { detail } : {}) }) });

/** One pinned 64 KiB suffix, shared by every pending input in this reconciliation. No timeline is acquired. */
export async function readNativeInputTail(locator: SessionRecordLocator, options: TailReadOptions & { path?: string } = {}): Promise<NativeInputTail> {
  if (locator.harness === 'opencode') return readOpenCodeInputTail(locator);
  if (locator.harness !== 'claude' && locator.harness !== 'codex') return incomplete('native_format_not_supported');
  let source: Awaited<ReturnType<typeof openWindowByteSource>> | undefined;
  try {
    const path = options.path ?? await (locator.harness === 'claude' ? resolveSessionFile(locator) : resolveRolloutFile(locator, false));
    const name = basename(path);
    if (locator.harness === 'claude' ? name !== `${locator.providerSessionId}.jsonl`
      : !name.startsWith('rollout-') || !name.endsWith(`-${locator.providerSessionId}.jsonl`)) return incomplete('native_session_changed');
    source = await openWindowByteSource(path);
    return await inspectNativeInputTail(source, locator, options);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return incomplete(error instanceof WindowBudgetExceeded ? 'native_read_budget_exhausted' : 'native_source_unreadable', String(error));
  } finally { await source?.close(); }
}

/**
 * OpenCode keeps every input by the id it was submitted under, delivered or still in its inbox. A session fed through
 * the terminal's plugin gives each Gugu input the id `msg_gugu_<id>`, so there absence is proven; any other session
 * (its chat-UI leg) is matched by the delivery's source ids, as the other harnesses are.
 */
function readOpenCodeInputTail(locator: SessionRecordLocator): NativeInputTail {
  let messages: Input[];
  try {
    messages = readOpenCodeUserInputs(locator);
  } catch (error) {
    return incomplete('native_source_unreadable', String(error));
  }
  const pluginFed = messages.some(message => message.id.startsWith('msg_gugu_'));
  return { find(input) {
    const match = messages.find(message => matchesDeliveryIdentity(input, message));
    if (match) return { state: 'received', nativeReceiptId: match.id };
    if (!pluginFed && !deliverySourceIds(input.text).length) return { state: 'incomplete', reason: 'native_input_identity_unavailable' };
    return { state: 'absent', reason: 'native_input_absent' };
  } };
}

// Tests can meter the actual offsets at this byte-source boundary without building giant fixtures.
export async function inspectNativeInputTail(source: WindowByteSource, locator: Pick<SessionRecordLocator, 'harness' | 'providerSessionId'>,
  { budget = createWindowBudget(), signal }: TailReadOptions = {}): Promise<NativeInputTail> {
  if (locator.harness !== 'claude' && locator.harness !== 'codex') return incomplete('native_format_not_supported');
  const page = await readBytePage(source, { budget, signal });
  if (page.kind === 'reset') return incomplete('native_source_changed');
  // The first LF is the only proven record boundary when the suffix starts inside a record/UTF-8 character.
  const first = page.start === 0 ? 0 : page.bytes.indexOf(10) + 1;
  if (page.start > 0 && first === 0) return incomplete('native_record_boundary_missing');
  const evidence = scanTailPage(page, first, locator, budget, signal);
  if (!evidence) return incomplete('native_session_changed');
  // Decode time is part of the read: append/replacement during decoding invalidates even a matching input.
  const final = await source.snapshot();
  if (!(['sourceId', 'sourceInstance', 'snapshotRevision', 'size'] as const).every(key => final[key] === page.snapshot[key])) return incomplete('native_source_changed');
  return { find(input) {
    const match = evidence.messages.find(message => matchesDeliveryIdentity(input, message));
    if (match) return { state: 'received', nativeReceiptId: match.id };
    const reason = evidence.reason ?? (!evidence.identityProven ? 'native_session_identity_unavailable'
      : !deliverySourceIds(input.text).length ? 'native_input_identity_unavailable' : null);
    return reason ? { state: 'incomplete', reason } : { state: 'absent', reason: 'native_input_absent' };
  } };
}

function scanTailPage({ bytes, start }: Extract<BytePageResult, { kind: 'page' }>, first: number,
  locator: Pick<SessionRecordLocator, 'harness' | 'providerSessionId'>, budget: WindowBudget, signal?: AbortSignal): TailEvidence | null {
  const last = bytes.lastIndexOf(10);
  const evidence: TailEvidence = { messages: [], identityProven: false,
    reason: bytes.length && last !== bytes.length - 1 ? 'native_record_incomplete' : start > 0 ? 'native_tail_does_not_cover_history' : null };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let end = last; end >= first;) {
    signal?.throwIfAborted();
    const offset = end === 0 ? 0 : bytes.lastIndexOf(10, end - 1) + 1;
    if (offset < first) break;
    const line = bytes.subarray(offset, end);
    end = offset - 1;
    if (!line.length) continue;
    try {
      budget.charge('examinedRecords', 1);
      budget.charge('decodedBytes', line.length);
    } catch (error) {
      if (!(error instanceof WindowBudgetExceeded)) throw error;
      evidence.reason = 'native_read_budget_exhausted'; break;
    }
    let raw: ReturnType<typeof parseJson> = null;
    try { raw = parseJson(decoder.decode(line)); } catch { /* Invalid UTF-8. */ }
    if (!raw) { evidence.reason = 'native_record_invalid'; continue; }
    if (!collectInput(raw, locator, start + offset, evidence)) return null;
  }
  return evidence;
}

function collectInput(raw: Record<string, unknown>, locator: Pick<SessionRecordLocator, 'harness' | 'providerSessionId'>, position: number, evidence: TailEvidence): boolean {
  const record = locator.harness === 'claude' ? readClaudeRecord(raw) : readCodexRecord(raw);
  const providerId = 'items' in record ? record.providerSessionId : record.meta?.providerSessionId;
  if (providerId && providerId !== locator.providerSessionId) return false;
  if (providerId === locator.providerSessionId) evidence.identityProven = true;
  if ('items' in record) {
    if (record.sidechain || !record.messageId) return true;
    const text = record.items.flatMap(item => item.kind === 'text' && item.role === 'user' ? [item.text] : []).join('\n');
    if (text) evidence.messages.push({ id: record.messageId, text });
    return true;
  }
  if (record.meta?.sidechain) return false;
  const item = record.item;
  if (item?.kind !== 'text' || item.role !== 'user') return true;
  const id = (raw.payload as { id?: unknown } | null)?.id;
  evidence.messages.push({ id: typeof id === 'string' ? id : `codex:${locator.providerSessionId}:byte:${position}`, text: item.text });
  return true;
}
