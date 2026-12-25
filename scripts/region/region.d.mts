export declare function regionAliases(env?: NodeJS.ProcessEnv): Record<'@gugu/core/region', string>
export declare function assertRegionInput(id: string, env?: NodeJS.ProcessEnv): void
export declare function regionGuard(env?: NodeJS.ProcessEnv): { name: string; enforce: 'pre'; load(id: string): null }
export declare const CN_MARK: string
export declare function clearOutputForRegion(dir: string, env?: NodeJS.ProcessEnv): void
export declare function assertRegionOutput(dirs: string[], env?: NodeJS.ProcessEnv): void
