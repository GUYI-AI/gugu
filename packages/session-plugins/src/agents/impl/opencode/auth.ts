import type { AgentAuthContext, AgentAuthStatus } from '@gugu/session-core/agents/plugins';
import {
  opencodeFamilyAuthStatus,
  opencodeFamilyModelCredential,
} from '../../helpers/opencode-family-credential';

// env 名单是家族共性(fork 认同一批变量),钉在家族 helper 里 —— 这里不重抄。
const familyAuthStatus = opencodeFamilyAuthStatus();

export async function opencodeAuthStatus(ctx: AgentAuthContext): Promise<AgentAuthStatus> {
  if (!isOpencodeV2(ctx.cliVersion)) return familyAuthStatus(ctx);
  // OpenCode 2.x keeps logins in its database (`credential` table), not auth.json, and `auth list` no longer prints
  // `N credentials`. Without `--standalone` it starts the background service (`opencode serve --service`), which
  // stays running after the command exits (2.4.3, gpu2 2026-12-02); 1.x rejects the flag, hence by version.
  try {
    const { stdout, stderr } = await ctx.exec(ctx.cli, ['auth', 'list', '--standalone'], { timeout: V2_AUTH_LIST_TIMEOUT_MS });
    return statusFromV2AuthList(`${stdout}\n${stderr}`);
  } catch {
    return { kind: 'unknown' };
  }
}

const V2_AUTH_LIST_TIMEOUT_MS = 15_000;

function isOpencodeV2(version: string | null | undefined): boolean {
  return version ? Number.parseInt(version, 10) >= 2 : false;
}

/**
 * 2.x `auth list` lists authenticated integrations only, one row each (`OpenCode  OpenCode   stored`), or says
 * `No authenticated integrations`. Anything else is not a reading.
 */
export function statusFromV2AuthList(output: string): AgentAuthStatus {
  const text = output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
  if (/No authenticated integrations/i.test(text)) return { kind: 'unauthenticated' };
  return text.split(/\r?\n/).some(line => /\S\s{2,}\S/.test(line)) ? { kind: 'authenticated' } : { kind: 'unknown' };
}

/**
 * 「自家默认模型有没有凭据」(#4956 默认预选规则)。opencode 无独立数据根变量
 * (`OPENCODE_HOME` 不在 agent-env 白名单里,引擎子进程看不到),所以不设 homeEnvVar guard。
 */
export const opencodeModelCredential = opencodeFamilyModelCredential({
  dataDirName: 'opencode',
  configFileBase: 'opencode',
  // `--pure` / `--standalone`: as the catalog probe, no plugin install; 2.x would otherwise leave its service running.
  modelList: { args: (cliVersion) => ['models', isOpencodeV2(cliVersion) ? '--standalone' : '--pure'] },
});
