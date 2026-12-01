export interface LogRecord {
  sink: 'main' | 'task'
  path: string
  limit: number
  line: string
}

export type LogPipeMessage = LogRecord | { flush: number }
