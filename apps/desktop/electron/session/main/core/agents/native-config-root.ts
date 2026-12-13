import { homedir } from 'node:os';
import { nativeHomeRoot } from '@gugu/session-core/agents/plugins/helpers';
import { requireNativeHome } from '@gugu/session-plugins/agents';

/** 用户自己的配置根:用户导出了 `CLAUDE_CONFIG_DIR` / `CODEX_HOME` 就是那里,否则这一家自己的默认那份(`nativeHomeRoot`)。 */
export function nativeConfigRoot(providerId: 'claude' | 'codex', env: Record<string, string | undefined> = process.env): string {
  return nativeHomeRoot(requireNativeHome(providerId), env, homedir());
}
