import type { TurnAnnotation } from '@gugu/session-core/acp/client';
import type { AnnotatedSend } from '../annotations/session-annotations';

type ComposerSendPort = {
  started?(): void;
  hasFailedAttachments(): boolean;
  /** How many files are attached (they go with the words, in the folder or on their way there). */
  attachedFiles(): number;
  status(value: 'blocked' | null): void;
  /** Call accepted inside the same durable acceptance that publishes the pending message. */
  deliver(text: string, annotations: TurnAnnotation[] | undefined, accepted: () => void): Promise<void>;
  committed(): void;
};

/**
 * The editor keeps custody of its live draft until persistence succeeds; failures never rewrite it. Files still going
 * into the folder go with the turn (`handOver`): the send never waits for them.
 */
export async function sendComposerInput({ text, annotations }: AnnotatedSend, port: ComposerSendPort): Promise<void> {
  if (!text && port.attachedFiles() === 0 && !annotations?.length) return;
  port.started?.();
  const failed = port.hasFailedAttachments();
  port.status(failed ? 'blocked' : null);
  if (failed) return;
  try { await port.deliver(text, annotations, port.committed); } catch { return; }
}
