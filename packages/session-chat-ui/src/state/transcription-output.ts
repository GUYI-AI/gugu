import { groupFileLink, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import type { ChatItem } from '@session-chat/model';

type TranscriptFile = { filename: string; href: string; sizeBytes?: number };

export type TranscriptionOutput = { kind: 'transcription'; id: string; startedAt?: number; completedAt?: number } & (
  | { status: 'running' | 'failed' | 'cancelled' | 'unavailable' }
  | { status: 'ready'; file: TranscriptFile }
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTranscriptFile(rawOutput: string | undefined): TranscriptFile | undefined {
  if (!rawOutput) return;
  let result: unknown;
  try {
    result = JSON.parse(rawOutput);
  } catch {
    return;
  }
  if (!isRecord(result)) return;
  const receipt = isRecord(result.structuredContent) ? result.structuredContent : result;
  const { fileRef, filename, mimeType, sizeBytes } = receipt;
  if (receipt.type !== 'artifact.ready' || receipt.kind !== 'document' || receipt.index !== 0
    || mimeType !== 'text/markdown' || typeof filename !== 'string' || !/\.md$/i.test(filename.trim())
    || !isRecord(fileRef) || typeof fileRef.item_id !== 'string') return;
  const reference = parseGroupFileLink(groupFileLink(fileRef.item_id));
  if (reference?.itemId !== fileRef.item_id.toLowerCase()) return;

  // The host's group-file opener resolves access at click time.
  return {
    filename,
    href: groupFileLink(reference.itemId),
    ...(typeof sizeBytes === 'number' && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 ? { sizeBytes } : {}),
  };
}

export function transcriptionOutputs(item: ChatItem, active: boolean, cancelled: boolean): readonly TranscriptionOutput[] {
  if (item.kind !== 'mcp-tool-call' || item.tool !== 'transcribe_audio' || item.parentToolCallId) return [];
  const tile = { kind: 'transcription', id: `${item.id}:transcription:0`, startedAt: item.at, completedAt: item.completedAt } as const;
  const file = readTranscriptFile(item.rawOutput) ?? readTranscriptFile(item.outputText);
  if (file) return [{ ...tile, status: 'ready', file }];
  if (item.status === 'error') return [{ ...tile, status: 'failed' }];
  if (item.status === 'running' && cancelled) return [{ ...tile, status: 'cancelled' }];
  if (item.status === 'running' && active) return [{ ...tile, status: 'running' }];
  return [{ ...tile, status: 'unavailable' }];
}
