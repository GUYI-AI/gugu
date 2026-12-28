import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins';
import { quotePowerShell } from '@gugu/session-core/exec';
import {
  integrationPluginRegistry,
  type IntegrationCliMethod,
} from '@gugu/session-plugins/integrations';
import { readAppSkills } from '../../agents/app-skills';
import { batchLinesInUtf8 } from '../../pty/windows-batch';
import { cliHomeEnv } from './cli-home';
import { cliLauncherDir, cliProgramsRoot, cliToolsRoot } from './cli-paths';
import { publishProgram } from '../../dependencies/publish-program';
import { installedCliTool, isCliToolInstalled, type InstalledCliTool } from './cli-tool-installer';
import { CLI_TOOLS, cliToolRecipe, type CliToolRecipe } from './cli-tools';
import { cliToolSupportsHost } from '@shared/integration-cli-platform';

/** 这家集成走官方命令行吗;是 → 它的那一条授权方式。 */
export function cliMethodOf(integrationId: string): IntegrationCliMethod | null {
  const methods = integrationPluginRegistry.get(integrationId)?.capabilities.auth.methods ?? [];
  const method = methods.find((candidate) => candidate.kind === 'cli');
  return method?.kind === 'cli' ? method : null;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * agent 敲的那个命令:一个小脚本,带上这个工具在咕咕里的登录态目录,再交给装好的程序。
 * 连上才写、断开就删 —— agent 的 PATH 上有它 = 在咕咕里连着。
 */
function cliLauncherScript(recipe: CliToolRecipe, installed: InstalledCliTool, platform: string = process.platform): string {
  if (platform === 'win32') {
    const quote = (value: string) => {
      if (/[\r\n"]/.test(value)) throw new Error('命令行工具的目录包含无效字符。');
      return value.replace(/%/g, '%%');
    };
    const env = Object.entries(cliHomeEnv(recipe, installed)).map(([key, value]) => `set "${key}=${quote(value)}"`);
    return ['@echo off', 'setlocal DisableDelayedExpansion', ...batchLinesInUtf8(env, `"${quote(installed.binPath)}" %*`), ''].join('\r\n');
  }
  const env = Object.entries(cliHomeEnv(recipe, installed))
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`)
    .join('\n');
  return `#!/bin/sh\n# 咕咕资源库里连上的 ${recipe.bin} ${installed.version}\n${env}\nexec ${shellQuote(installed.binPath)} "$@"\n`;
}

function powershellLauncherScript(recipe: CliToolRecipe, installed: InstalledCliTool): string {
  const entries = Object.entries(cliHomeEnv(recipe, installed));
  const previous = entries.map(([key]) => `${quotePowerShell(key)}=[Environment]::GetEnvironmentVariable(${quotePowerShell(key)},'Process')`).join(';');
  const env = entries.map(([key, value]) => `$env:${key}=${quotePowerShell(value)}`).join('\r\n');
  // Windows PowerShell 5.1 reads a script with no BOM in the system's ANSI code page, which garbles a non-ASCII path.
  // PowerShell environment variables survive a script's local scope. Restore
  // the caller's values even when the vendor executable fails.
  return `\uFEFF$guguCliPrevious=@{${previous}}\r\ntry {\r\n${env}\r\n& ${quotePowerShell(installed.binPath)} @args\r\n$guguCliExit=$LASTEXITCODE\r\n} finally {\r\nforeach ($guguCliKey in $guguCliPrevious.Keys) { [Environment]::SetEnvironmentVariable($guguCliKey,$guguCliPrevious[$guguCliKey],'Process') }\r\n}\r\nexit $guguCliExit\r\n`;
}

export async function publishCliLauncher(recipe: CliToolRecipe, installed: InstalledCliTool, guguHome?: string): Promise<void> {
  const dir = cliLauncherDir(guguHome);
  await fs.mkdir(dir, { recursive: true });
  const scripts = process.platform === 'win32' ? {
    [`${recipe.bin}.cmd`]: cliLauncherScript(recipe, installed),
    [`${recipe.bin}.ps1`]: powershellLauncherScript(recipe, installed),
  } : { [recipe.bin]: cliLauncherScript(recipe, installed) };
  for (const [name, script] of Object.entries(scripts)) await writeLauncher(path.join(dir, name), script);
}

async function writeLauncher(file: string, script: string): Promise<void> {
  const previous = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (previous === script) {
    if (!((await fs.stat(file)).mode & 0o111)) await fs.chmod(file, 0o755);
    return;
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, script, { mode: 0o755 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function removeCliLauncher(recipe: CliToolRecipe, guguHome?: string): Promise<void> {
  for (const suffix of ['', '.cmd', '.ps1']) await fs.rm(path.join(cliLauncherDir(guguHome), recipe.bin + suffix), { force: true });
}

/**
 * @@@adopt-account-tools - Each account used to install these programs under its own `integration-tools`. At start, the
 * version in use moves to the computer's folder and its launcher names the new place, so nobody downloads again. One
 * that cannot be moved is installed anew when it is next needed.
 */
export async function adoptAccountCliTools(warn: (message: string, detail: object) => void): Promise<void> {
  for (const tool of CLI_TOOLS) {
    const recipe = cliToolRecipe(tool);
    const from = path.join(cliToolsRoot(), tool, recipe.version);
    const to = path.join(cliProgramsRoot(), tool, recipe.version);
    if (!existsSync(path.join(from, '.complete'))) continue;
    try {
      await fs.mkdir(path.dirname(to), { recursive: true });
      publishProgram(from, to, () => existsSync(path.join(to, '.complete')));
      // Left where another account's copy was already there.
      await fs.rm(from, { recursive: true, force: true });
      const launcher = path.join(cliLauncherDir(), process.platform === 'win32' ? `${recipe.bin}.cmd` : recipe.bin);
      if (existsSync(launcher)) await publishCliLauncher(recipe, installedCliTool(tool));
    } catch (error) {
      warn('could not move an installed connector tool; it will be installed again', { tool, error: String(error) });
    }
  }
}

/**
 * 已连接的官方命令行带给会话的 skills(钉钉的 `dws`、企业微信的 `wecomcli-*`)。和 App 的 skills 走同一条路
 * (#6387:能原生挂载的 harness 挂成自己的 skill,别的在开场列出 SKILL.md 的位置)。
 * 读不了的那一份由 `readExtensionSkills` 说出来、❌ 抛 —— 会话永远要能开。
 */
export async function connectedCliSkills(
  isConfigured: (integrationId: string) => Promise<boolean>,
  onProblem: (message: string) => void
): Promise<ExtensionSkill[]> {
  const skills: ExtensionSkill[] = [];
  for (const plugin of integrationPluginRegistry.getAll()) {
    const integrationId = plugin.metadata.id;
    const method = cliMethodOf(integrationId);
    if (!method || !cliToolSupportsHost(method.tool, { platform: process.platform, arch: process.arch }) || !(await isConfigured(integrationId))) continue;
    if (!isCliToolInstalled(method.tool)) {
      onProblem(`integration ${integrationId}: ${method.tool} is connected but not installed; its skills are left out.`);
      continue;
    }
    const installed = installedCliTool(method.tool);
    try {
      // The selected binary can change after restore or adopting a verified preinstall.
      // Refresh only connected entries; account credentials stay in the same HOME.
      await publishCliLauncher(cliToolRecipe(method.tool), installed);
    } catch (error) {
      onProblem(`integration ${integrationId}: command launcher is unavailable: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    skills.push(...readAppSkills(integrationId, installed.skillsDir, onProblem));
  }
  return skills;
}
