import { groupFileLink, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink';
import type { ChatItem } from '../model';

type VideoFile = { href: string; filename: string; duration?: number };
export type VideoOutput = { kind: 'video'; id: string; poster?: string; startedAt?: number; completedAt?: number } & (
  | { status: 'queued' | 'running' | 'failed' | 'cancelled' | 'unavailable' }
  | { status: 'ready'; file: VideoFile }
);

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
}

function payload(raw?: string) {
  if (!raw) return;
  try {
    const value = record(JSON.parse(raw));
    return record(value?.structuredContent) ?? value;
  } catch {
    return undefined;
  }
}

function fileLink(ref: unknown): string | undefined {
  const id = record(ref)?.item_id;
  if (typeof id !== 'string') return;
  const parsed = parseGroupFileLink(groupFileLink(id));
  if (parsed?.itemId === id.toLowerCase()) return groupFileLink(parsed.itemId);
}

function videoFile(receipt: Record<string, unknown> | undefined): VideoFile | undefined {
  if (receipt?.type !== 'artifact.ready' || receipt.kind !== 'video' || receipt.index !== 0) return;
  const { filename, mimeType, durationSeconds } = receipt;
  const href = fileLink(receipt.fileRef);
  if (!href || typeof filename !== 'string' || !filename.trim() || typeof mimeType !== 'string' || !mimeType.startsWith('video/')) return;
  const duration = typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : undefined;
  return { href, filename, duration };
}

export function videoOutput(item: ChatItem, active: boolean, cancelled: boolean): VideoOutput | undefined {
  if (item.kind !== 'mcp-tool-call' || item.tool !== 'generate_video') return;
  const receipt = payload(item.rawOutput);
  const tile = { kind: 'video', id: `${item.id}:video:0` } as const;
  // Some providers record only the MCP text block; both carry the same validated receipt.
  for (const output of [receipt, payload(item.outputText)]) {
    const file = videoFile(output);
    if (file) return { ...tile, status: 'ready', file, poster: fileLink(output?.thumbnailRef), completedAt: item.completedAt };
  }
  if (item.status === 'error' || receipt?.type === 'job.failed') return { ...tile, status: 'failed' };
  if (item.status === 'running' && cancelled) return { ...tile, status: 'cancelled' };
  if (item.status === 'running' && active) {
    const status = receipt?.type === 'job.updated' && receipt.status === 'queued' ? 'queued' : 'running';
    return { ...tile, status, startedAt: item.at, poster: fileLink(payload(item.rawInput)?.imageRef) };
  }
  return { ...tile, status: 'unavailable' };
}
