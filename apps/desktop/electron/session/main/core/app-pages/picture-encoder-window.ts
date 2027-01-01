import { ownPictureEncoder } from './picture-stream';

/** `data` absent: the stream ends. */
export type PictureEncoderAsk = { stream: string; mime?: string; data?: string };

/** The streams this window encodes for each account's process, which end with its link. */
const held = new Map<string, Set<string>>();

export async function answerPictureEncoderRequest({ stream, mime, data }: PictureEncoderAsk, account: string): Promise<unknown> {
  const streams = held.get(account) ?? new Set<string>();
  held.set(account, streams);
  if (mime === undefined || data === undefined) {
    streams.delete(stream);
    ownPictureEncoder.close(stream);
    return;
  }
  streams.add(stream);
  return ownPictureEncoder.encode(stream, mime, data);
}

export function endPictureEncoding(account: string): void {
  for (const stream of held.get(account) ?? []) ownPictureEncoder.close(stream);
  held.delete(account);
}
