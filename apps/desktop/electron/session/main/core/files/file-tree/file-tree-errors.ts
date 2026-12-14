import type { FileTreeError } from '@gugu/session-core/files';

export type FileTreeOperationError = { type: 'not_found' } | FileTreeError;
