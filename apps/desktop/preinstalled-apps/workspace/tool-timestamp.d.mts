export function formatMcpTimestampUtcPlus8<T>(value: T): T extends string ? string : T
export function withMcpTimestamps<T extends object>(row: T, ...fields: string[]): T
export function withMcpSessionTimestamps<T extends object>(row: T): T
