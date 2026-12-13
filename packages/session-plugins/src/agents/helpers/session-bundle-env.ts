import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';

/**
 * 会话物化器给子进程的那份环境变量的共用部件 —— 各家 session-bundle.ts 曾各抄一份。
 */

/** `bundle.env` 里真正有值的那些,原样交给子进程;值为 `undefined` 的键不出现。 */
export function definedEnv(env: SessionCapabilityBundle['env']): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
}

/**
 * 远程(非 stdio)MCP server 的 Authorization 另有去处(MCP 的 header,或宿主按 server 名重新解析),
 * 承载它的那个环境变量 ❌ 再留在子进程环境里。原地删。
 */
export function dropRemoteMcpAuthorizationEnv(
  env: Record<string, string>,
  servers: SessionCapabilityBundle['mcpServers']
): void {
  for (const server of servers) {
    if (server.transport !== 'stdio' && server.authorizationEnv) delete env[server.authorizationEnv];
  }
}

/**
 * 同上,另把 stdio server 的 `env` 引用到的那些变量也删掉 —— 它们只该进那台 server 自己的进程。原地删。
 */
export function dropMcpCredentialEnv(
  env: Record<string, string>,
  servers: SessionCapabilityBundle['mcpServers']
): void {
  for (const server of servers) {
    if (server.transport !== 'stdio' && server.authorizationEnv) delete env[server.authorizationEnv];
    if (server.transport === 'stdio') {
      for (const ref of Object.values(server.env ?? {})) delete env[ref];
    }
  }
}
