/** Sources with stored read-only history. Cursor, WorkBuddy and Grok Bot import; 'chatgpt' rows came from the retired export-file import. */
export type ExternalImportSource = 'chatgpt' | 'cursor' | 'grok-bot' | 'workbuddy'
export type LocalHistorySource = Exclude<ExternalImportSource, 'chatgpt'>

export interface ExternalMessage {
  role: 'user' | 'assistant'
  text: string
  at: number | null
}

export interface ExternalConversation {
  sourceId: string
  title: string
  warning?: string
  messages: ExternalMessage[]
}

export interface ExternalImportHistoryEntry {
  title: string
  projectId: null
  sessionId: string
  importedAt: number
}

export interface ExternalImportScan {
  warning?: string
  count: number
  pending: boolean
}

export interface ExternalImportPage {
  title: string
  messages: ExternalMessage[]
  nextOffset: number | null
}

export interface ExternalImportBatch {
  imported: ExternalImportHistoryEntry[]
  issues?: { sourceId: string; title: string; reason: string; partial: boolean }[]
  alreadyImported: number
  failed: number
  done: number
  total: number
}

export const externalImportChannels = {
  scan: 'external-history:scan',
  start: 'external-history:start',
  next: 'external-history:next',
  cancel: 'external-history:cancel',
  list: 'external-history:list',
  read: 'external-history:read',
} as const
