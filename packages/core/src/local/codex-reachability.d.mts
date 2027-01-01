export declare function chatgptReachable(env?: Record<string, string | undefined>): Promise<boolean | null>
export declare function routingFailureKind(error: unknown, probe?: () => Promise<boolean | null>): Promise<'unreachable' | 'discovery-failed' | null>
