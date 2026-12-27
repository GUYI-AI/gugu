import { homedir } from 'node:os';
import { join } from 'node:path';
import { agentHomesHome, type SessionBundleDescriptor } from '@gugu/session-core/agents/plugins';
import { harnessOsHome, nativeHomeRoot, resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { loginShellEnv } from '@main/utils/userEnv';
import { readSkillFolders, type SkillFolder } from './skill-folders';
import { createLogger } from '../../../../foundation/lib/logger';

const log = createLogger('skills/dirs');

/**
 * #1800 Where one harness reads skills, as folders on this machine: the harness's own `skills` declaration
 * (session-bundle `HarnessSkills`) resolved against the environment a real session of it gets. The one reader for
 * the new-task skill picker, the skill library (a live view of every harness's user-level folders), the Marketplace
 * and "this harness already has a skill of that name". ❌ A second table of folders anywhere else.
 */
type HarnessSkillDir = { dir: string; scope: 'project' | 'config' | 'home' };
type HarnessSkillDirs = { dirs: HarnessSkillDir[]; builtIn: string[] };

/** The config root this harness reads in a session: Gugu's managed one when it manages it, else the person's own. */
function harnessConfigRoot(bundle: SessionBundleDescriptor, env: Record<string, string | undefined>, osHome = homedir()): string | null {
  if (bundle.configRoot) return nativeHomeRoot(bundle.configRoot, env, osHome);
  if (bundle.nativeHome) return nativeHomeRoot(bundle.nativeHome, env, osHome);
  if (bundle.acpConfigRoot) {
    const root = env[bundle.acpConfigRoot.envVar]?.trim()
      || (process.env.GUGU_HOME ? join(process.env.GUGU_HOME, ...bundle.acpConfigRoot.guguHomePath) : null);
    if (!root) throw new Error('Agent configuration directory is unavailable');
    return root;
  }
  return null;
}

/** Nearest first (project, then the config root, then shared home folders), the order harnesses resolve a name in. */
export function harnessSkillDirsOf(
  bundle: SessionBundleDescriptor,
  env: Record<string, string | undefined>,
  input: { projectDir?: string; osHome?: string } = {},
): HarnessSkillDirs {
  const skills = bundle.skills;
  if (!skills) return { dirs: [], builtIn: [] };
  const osHome = input.osHome ?? homedir();
  const configRoot = skills.configRoot?.length || skills.builtIn?.length ? harnessConfigRoot(bundle, env, osHome) : null;
  const dirs: HarnessSkillDir[] = [];
  const add = (dir: string, scope: HarnessSkillDir['scope']) => { if (!dirs.some((row) => row.dir === dir)) dirs.push({ dir, scope }); };
  if (input.projectDir) for (const path of skills.project) add(join(input.projectDir, path), 'project');
  if (configRoot) for (const path of skills.configRoot ?? []) add(join(configRoot, path), 'config');
  // The shared home folders hang off the same OS home as the harness's own root (Codex: `dirs::home_dir`), resolved only
  // when asked for; one that cannot be resolved costs only itself, not the project and config skills above.
  if (skills.home?.length) {
    let skillHome: string | null = null;
    try { skillHome = harnessOsHome(bundle.nativeHome ?? bundle.configRoot ?? {}, osHome); }
    catch (error) { log.error({ error: error instanceof Error ? error.message : String(error) }, 'Could not resolve the shared skill home; listing the other skill folders'); }
    if (skillHome) for (const path of skills.home) add(join(skillHome, path), 'home');
  }
  return { dirs, builtIn: configRoot ? (skills.builtIn ?? []).map((path) => join(configRoot, path)) : [] };
}

/**
 * The folders a session of this harness reads, by path alone: Gugu's managed root for the harnesses it manages (the same
 * pure resolution the agent homes use), the person's environment otherwise. ❌ Resolve through the spawn environment:
 * that provisions and migrates every managed home it is asked about, and a skill list must not do that to a harness
 * the person never used.
 */
export async function harnessSkillDirs(providerId: string, input: { projectDir?: string } = {}): Promise<HarnessSkillDirs> {
  const bundle = pluginRegistry.get(providerId)?.capabilities.sessionBundle;
  if (!bundle?.skills) return { dirs: [], builtIn: [] };
  const env: Record<string, string | undefined> = { ...process.env, ...loginShellEnv() };
  if (bundle.configRoot) {
    const managed = resolveAgentHome({ providerId, injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
      guguHome: agentHomesHome(process.env), osHomeDir: homedir(), sourceEnv: env });
    if (managed) env[bundle.configRoot.envVar] = managed.configRoot;
  }
  return harnessSkillDirsOf(bundle, env, input);
}

/** One of a harness's skill folders: missing is empty, and dot folders and its built-ins are not the person's skills. */
export function readHarnessSkills(dir: string, builtIn: readonly string[], onProblem: (message: string) => void = () => {}): SkillFolder[] {
  return readSkillFolders(dir, onProblem, { missing: 'empty', skip: (path, folder) => folder.startsWith('.') || builtIn.includes(path) })
}
