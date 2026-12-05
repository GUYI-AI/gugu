import type { TurnAnnotation } from '@gugu/session-core/acp/client';
import type { AnnotatedSend } from '../annotations/session-annotations';

type ComposerSendPort = {
  started?(): void;
  unsettled(): boolean;
  waitForUploads(): Promise<void>;
  hasFailedAttachments(): boolean;
  /** How many attached files are placed (their links go with the words). */
  placedFiles(): number;
  status(value: 'waiting' | 'blocked' | null): void;
  deliver(text: string, annotations?: TurnAnnotation[]): void | Promise<void>;
  committed(): void;
};

/** The editor keeps custody of its live draft until persistence succeeds; failures never rewrite it. */
export async function sendComposerInput({ text, annotations }: AnnotatedSend, port: ComposerSendPort): Promise<void> {
  if (text || annotations?.length || port.unsettled() || port.placedFiles()) port.started?.();
  if (port.unsettled()) {
    port.status('waiting');
    await port.waitForUploads();
  }
  const failed = port.unsettled() || port.hasFailedAttachments();
  port.status(failed ? 'blocked' : null);
  if (failed) return;
  if (!text && port.placedFiles() === 0 && !annotations?.length) return;
  try { await port.deliver(text, annotations); } catch { return; }
  port.committed();
}
