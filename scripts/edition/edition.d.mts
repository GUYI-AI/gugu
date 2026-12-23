export declare const PERSONAL_EDITION_DIR: string
export declare const DEFAULT_EDITION_DIR: string
export declare function editionDir(env?: NodeJS.ProcessEnv): string
export declare function editionAliases(env?: NodeJS.ProcessEnv): Record<'@gugu/edition-api' | '@gugu/edition', string>
export declare function editionImportViolations(dir: string): string[]
export declare function assertEditionImports(dir: string): void
export declare function editionGuard(env?: NodeJS.ProcessEnv): { name: string; buildStart(): void }
