import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { harnessSkillDirs } from './skill-dirs';
import { parse } from 'yaml';

export type NativeCreationSkill = { id: string; name: string; description: string };

/** Real SKILL.md files only. Missing directories are empty; permission and read failures remain failures. */
export async function readNativeCreationSkills(roots: readonly string[], builtIn: readonly string[] = []): Promise<NativeCreationSkill[]> {
  const visited = new Set<string>();
  // A harness's own built-ins (Codex `skills/.system`) are not the person's skills.
  for (const path of builtIn) visited.add(await fs.realpath(path).catch(() => path));
  const skills = new Map<string, NativeCreationSkill>();
  async function visit(path: string): Promise<void> {
    let real: string;
    try { real = await fs.realpath(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (visited.has(real)) return;
    visited.add(real);
    const entries = await fs.readdir(real, { withFileTypes: true });
    if (entries.some((entry) => entry.name === 'SKILL.md' && entry.isFile())) {
      const file = join(real, 'SKILL.md');
      const text = await fs.readFile(file, 'utf8');
      const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      const fields = frontmatter ? parse(frontmatter[1]) as Record<string, unknown> | null : null;
      if (typeof fields?.name !== 'string' || !fields.name.trim() || typeof fields.description !== 'string' || !fields.description.trim()) throw new Error(`Invalid skill metadata: ${file}`);
      // Project roots come first and override the same native skill name, as in the agent's discovery order.
      if (!skills.has(fields.name)) skills.set(fields.name, { id: file, name: fields.name, description: fields.description });
      return;
    }
    for (const entry of entries) if (entry.isDirectory() || entry.isSymbolicLink()) {
      const child = join(real, entry.name);
      if ((await fs.stat(child)).isDirectory()) await visit(child);
    }
  }
  for (const root of roots) await visit(root);
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The harness's own declared skill folders (`harnessSkillDirs`), project first; no App catalog or process launch. */
export async function createSkills(input: { harness: string; projectId?: string }) {
  try {
    const { readProjects } = await import('../projects/operations/getProjects');
    const project = input.projectId ? readProjects().find((one) => one.id === input.projectId) : null;
    if (input.projectId && !project) throw new Error('Project is unavailable on this device');
    const { dirs, builtIn } = await harnessSkillDirs(input.harness, project ? { projectDir: project.path } : {});
    return { ok: true as const, value: { skills: await readNativeCreationSkills(dirs.map((row) => row.dir), builtIn) } };
  } catch (error) {
    return { ok: false as const, error: { code: 'skills_unavailable', message: error instanceof Error ? error.message : String(error) } };
  }
}
