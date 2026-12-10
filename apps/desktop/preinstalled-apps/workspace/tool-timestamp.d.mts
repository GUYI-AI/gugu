export function formatMcpTimestamp<T>(value: T, timeZone?: string): T extends string ? string : T
export function withMcpTimestamps<T extends object>(row: T, timeZone: string, ...fields: string[]): T
export function withMcpSessionTimestamps<T extends object>(row: T, timeZone: string): T
