import { execFile } from '@gugu/core/local/childProcess';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { cliToolEnv } from './cli-login';
import { ensureCliTool, installedCliTool } from './cli-tool-installer';
import { cliToolRecipe } from './cli-tools';
import type { IntegrationCliTool } from '@gugu/session-plugins/integrations';

/** On Windows some tools keep credentials in the registry, outside `home`
 * (`windowsResetArgs`). Removing files alone would leave the authorization usable. */
export async function removeCliCredentials(tool: IntegrationCliTool): Promise<void> {
  const recipe = cliToolRecipe(tool);
  if (process.platform === 'win32' && recipe.windowsResetArgs) {
    const installed = await ensureCliTool(tool);
    await fs.mkdir(installed.homeDir, { recursive: true });
    try {
      for (const args of recipe.windowsResetArgs(installed.homeDir)) {
        await promisify(execFile)(installed.binPath, args, {
          env: cliToolEnv(recipe, installed), windowsHide: true, timeout: 15_000,
        });
      }
    } catch (cause) {
      throw new Error('登录信息未能清除，请重试断开连接。', { cause });
    }
  }
  await fs.rm(installedCliTool(tool).homeDir, { recursive: true, force: true });
}
