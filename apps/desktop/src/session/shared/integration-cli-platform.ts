import type { IntegrationCliTool } from '@gugu/session-plugins/integrations';

const CLI_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'] as const;
export type CliPlatform = typeof CLI_PLATFORMS[number];
export type CliExecutionHost = { platform: string; arch: string };

export function cliPlatform({ platform, arch }: CliExecutionHost): CliPlatform | undefined {
  const key = `${platform}-${arch}`;
  return CLI_PLATFORMS.find(candidate => candidate === key);
}

/** Go release assets name a platform `windows-arm64.zip`, `darwin-amd64.tar.gz`, …; dws and lark-cli share the scheme. */
export function releaseAssetSuffix(platform: CliPlatform): string {
  const [os, arch] = platform.split('-') as [string, string];
  const name = `${os === 'win32' ? 'windows' : os}-${arch === 'x64' ? 'amd64' : arch}`;
  return os === 'win32' ? `${name}.zip` : `${name}.tar.gz`;
}

/** Published binaries alone are insufficient: credentials and disconnect must
 * also be isolated from a separately installed vendor CLI. On Windows:
 *  · wecom-cli publishes no win32-arm64 package;
 *  · tmeet keeps credentials under a fixed HKCU key named by the user's openId,
 *    so the same account would collide with the user's own tmeet. */
const WINDOWS_CLI_TOOLS: Record<'win32-arm64' | 'win32-x64', readonly IntegrationCliTool[]> = {
  'win32-arm64': ['dws', 'lark-cli'],
  'win32-x64': ['dws', 'lark-cli', 'wecom-cli'],
};

export function cliToolSupportsHost(tool: IntegrationCliTool, host: CliExecutionHost): boolean {
  const platform = cliPlatform(host);
  if (platform === 'win32-arm64' || platform === 'win32-x64') return WINDOWS_CLI_TOOLS[platform].includes(tool);
  return !!platform;
}

export function supportedCliIntegrations<T extends { auth: { methods: { kind: string; tool?: IntegrationCliTool }[] } }>(
  entries: readonly T[], host: CliExecutionHost | null | undefined
): T[] {
  if (!host) return [...entries];
  return entries.flatMap(entry => {
    const methods = entry.auth.methods.filter(method => method.kind !== 'cli' || !!method.tool && cliToolSupportsHost(method.tool, host));
    return methods.length ? [{ ...entry, auth: { ...entry.auth, methods } }] : [];
  });
}
