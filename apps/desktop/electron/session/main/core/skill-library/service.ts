import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { KV } from '@main/db/kv';
import { log } from '@main/lib/logger';
import type { LibrarySkill, ProjectSkill } from '@shared/skill-library';
import { listPlugins } from '../agents/plugin-registry';
import { harnessSkillDirs, readHarnessSkills } from '../agents/skill-dirs';
import type { SkillFolder } from '../agents/skill-folders';
import { importedSkillsRoot } from './plan';
import { planLibrarySkills } from './plan';

type Imported = { dir: string; from: string; path: string };
const libraryKV = new KV<{ enabled: Record<string, boolean>; folders: string[]; imported: Imported[] }>('skill-library');

const real = (path: string) => fs.realpath(path).catch(() => path);


/**
 * #1800 资源库 → 技能(见 `@shared/skill-library`)。存的只有三样:每个技能的开关、人加的文件夹、导入来的那几份的来处;
 * 技能本身每次现读 —— 引用的就是原件,没有第二份状态会过期。
 */
export class SkillLibraryService {
  constructor(private readonly onProblem: (message: string) => void = (message) => log.warn({ message }, 'skill library: left out')) {}

  /**
   * Every harness's own user-level folders, then folders the person added, then imports. One folder read by several
   * harnesses (`~/.agents/skills`) is one row with all its readers. A shared home folder starts off: sharing it with the
   * harnesses that do not read it themselves is the person's call (11-29 decision ②); a harness's own folder starts on.
   */
  async list(): Promise<LibrarySkill[]> {
    const enabled = (await libraryKV.get('enabled')) ?? {};
    const rows = new Map<string, LibrarySkill>();
    const put = async (folder: SkillFolder, source: LibrarySkill['source'], on: boolean) => {
      const id = await real(folder.dir);
      const known = rows.get(id);
      if (known) {
        if (known.source.kind === 'harness' && source.kind === 'harness') {
          for (const reader of source.readers) if (!known.source.readers.includes(reader)) known.source.readers.push(reader);
        }
        return;
      }
      rows.set(id, { id, ...folder, source, enabled: enabled[id] ?? on });
    };
    for (const plugin of listPlugins()) {
      const providerId = plugin.metadata.id;
      let dirs: Awaited<ReturnType<typeof harnessSkillDirs>>;
      try { dirs = await harnessSkillDirs(providerId); }
      catch (error) { this.onProblem(`${providerId}: skill folders unavailable: ${(error as Error).message}`); continue; }
      for (const { dir, scope } of dirs.dirs) {
        for (const folder of readHarnessSkills(dir, dirs.builtIn, this.onProblem)) {
          await put(folder, { kind: 'harness', readers: [providerId], root: dir, shared: scope === 'home' }, scope !== 'home');
        }
      }
    }
    for (const path of (await libraryKV.get('folders')) ?? []) {
      const parent = join(path, '..');
      const folder = readHarnessSkills(parent, [], this.onProblem).find((one) => one.dir === path);
      if (folder) await put(folder, { kind: 'folder', path }, true);
      else this.onProblem(`added skill folder is gone or has no valid SKILL.md: ${path}`);
    }
    const imported = (await libraryKV.get('imported')) ?? [];
    for (const folder of readHarnessSkills(importedSkillsRoot(), [], this.onProblem)) {
      const record = imported.find((row) => row.dir === folder.dir);
      await put(folder, { kind: 'imported', from: record?.from ?? 'unknown', path: record?.path ?? folder.dir }, true);
    }
    return [...rows.values()];
  }

  async setEnabled(id: string, value: boolean): Promise<void> {
    if (!(await this.list()).some((skill) => skill.id === id)) throw new Error(`Skill not in the library: ${id}`);
    await libraryKV.setOrThrow('enabled', { ...((await libraryKV.get('enabled')) ?? {}), [id]: value });
  }

  /** Add a folder by reference: it must hold a SKILL.md with a name and a description. */
  async addFolder(path: string): Promise<LibrarySkill> {
    const folder = readHarnessSkills(join(path, '..'), []).find((one) => one.dir === path);
    if (!folder) throw new Error(`No SKILL.md with a name and a description in ${path}`);
    const id = await real(path);
    const current = await this.list();
    const known = current.find((skill) => skill.id === id);
    if (known) return known;
    if (current.some((skill) => skill.name === folder.name)) throw new Error(`A skill named ${folder.name} is already in the library`);
    await libraryKV.setOrThrow('folders', [...((await libraryKV.get('folders')) ?? []), path]);
    return (await this.list()).find((skill) => skill.id === id)!;
  }

  /** Only what Gugu added can be removed here; a harness's own skill stays its own (turn it off instead). */
  async remove(id: string): Promise<void> {
    const skill = (await this.list()).find((one) => one.id === id);
    if (!skill) throw new Error(`Skill not in the library: ${id}`);
    if (skill.source.kind === 'harness') throw new Error(`${skill.name} belongs to ${skill.source.readers.join(', ')}; turn it off instead`);
    if (skill.source.kind === 'folder') {
      const path = skill.source.path;
      await libraryKV.setOrThrow('folders', ((await libraryKV.get('folders')) ?? []).filter((one) => one !== path));
    } else {
      const root = importedSkillsRoot();
      if (!skill.dir.startsWith(root + '/') && !skill.dir.startsWith(root + '\\')) throw new Error(`Refusing to delete outside ${root}: ${skill.dir}`);
      // An import is a link onto its hidden complete copy (atomic publication): remove both.
      for (const path of [skill.dir, skill.id]) {
        if (path === root || !path.startsWith(root)) continue;
        await fs.rm(path, { recursive: true, force: true });
      }
      await libraryKV.setOrThrow('imported', ((await libraryKV.get('imported')) ?? []).filter((row) => row.dir !== skill.dir));
    }
  }

  /** Data import records where a copy came from, so the row can say it. */
  async recordImported(rows: readonly Imported[]): Promise<void> {
    const kept = ((await libraryKV.get('imported')) ?? []).filter((row) => !rows.some((one) => one.dir === row.dir));
    await libraryKV.setOrThrow('imported', [...kept, ...rows]);
  }

  /**
   * What goes into one session of `providerId` working in `projectDir`: the enabled skills, minus every name this harness
   * already reads itself there (its own copy wins, and the same folder is never mounted twice). One per name.
   */
  async forSession(providerId: string, projectDir?: string): Promise<{ skills: LibrarySkill[]; own: string[] }> {
    const dirs = await harnessSkillDirs(providerId, projectDir ? { projectDir } : {});
    const own = new Set<string>();
    for (const { dir } of dirs.dirs) for (const folder of readHarnessSkills(dir, dirs.builtIn)) own.add(folder.name);
    const skills = planLibrarySkills(await this.list(), own);
    return { skills, own: [...own] };
  }

  /** A project's own skills, read only: every harness's declared project folders, one row per folder. */
  async projectSkills(projectDir: string): Promise<ProjectSkill[]> {
    const rows = new Map<string, ProjectSkill>();
    for (const plugin of listPlugins()) {
      const providerId = plugin.metadata.id;
      const dirs = await harnessSkillDirs(providerId, { projectDir }).catch(() => null);
      for (const { dir, scope } of dirs?.dirs ?? []) {
        if (scope !== 'project') continue;
        for (const folder of readHarnessSkills(dir, [], this.onProblem)) {
          const id = await real(folder.dir);
          const known = rows.get(id);
          if (known) { if (!known.readers.includes(providerId)) known.readers.push(providerId); continue; }
          rows.set(id, { ...folder, root: dir.slice(projectDir.length + 1), readers: [providerId] });
        }
      }
    }
    return [...rows.values()];
  }
}

export const skillLibraryService = new SkillLibraryService();
