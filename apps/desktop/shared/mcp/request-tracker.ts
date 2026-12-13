/**
 * Track each tool call. When supplied, `toolName` is also recorded with its elapsed time so slow IM
 * calls identify the actual tool instead of leaving the host log to guess.
 */
export type GuguMcpRequestTracker = <T>(work: Promise<T>, toolName?: string, requestId?: string | number) => Promise<T>
