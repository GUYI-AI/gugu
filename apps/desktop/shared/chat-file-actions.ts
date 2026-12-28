import type { FileContext } from '@gugu/core/shared/fileResolver'

/** A menu gesture names an authorized revision. It never supplies a file path. */
export type FilePick = { sha: string; action: 'download' | 'saveAs' | 'reveal' | 'copy' } | { sha: string; action: 'open'; handler: string }
export type FileChoice = { label: string; icon?: string; pick: FilePick }
export type FileOption = FileChoice | { label: string; choices: FileChoice[] }
export type ChatFileActions = (source: Pick<FileContext, 'ref' | 'actor'>, pick?: FilePick | 'menu', scope?: number) => Promise<FileOption[]>
