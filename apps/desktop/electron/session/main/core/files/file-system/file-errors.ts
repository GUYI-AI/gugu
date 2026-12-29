import type { FileError } from '@gugu/session-core/files';

export function fileErrorToMessage(error: FileError): string {
  return error.message;
}
