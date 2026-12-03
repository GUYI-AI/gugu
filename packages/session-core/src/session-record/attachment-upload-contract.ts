/** The host protocol from which a session's input may carry files and a dropped folder may be copied into its workspace. */
export const SESSION_ATTACHMENT_PROTOCOL = 16;
/** A resumable file written into a workspace (an owner notification's file). */
export const ATTACHMENT_UPLOAD_CHUNK_BYTES = 128 * 1024;
export type AttachmentUploadSpec = {
  uploadId: string;
  itemId: string;
  name: string;
  size: number;
  sha256: string;
};
export type AttachmentUploadState = {
  state: 'uploading' | 'committed';
  received: number;
  total: number;
  chunkBytes: number;
  workspacePath: string;
};
export type AttachmentUploadChunk = AttachmentUploadSpec & { offset: number; data: string; chunkSha256: string };
