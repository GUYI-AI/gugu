import { currentAgentPolicy } from '../../../../../edition-api/lib/agentPolicy';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { KV } from '@main/db/kv';
import { log } from '@main/lib/logger';
import type { LibrarySkill, ProjectSkill } from '@shared/skill-library';
import { listPlugins } from '../agents/plugin-registry';
import { harnessSkillDirs, readHarnessSkills } from '../agents/skill-dirs';
import type { SkillFolder } from '../agents/skill-folders';
import { fetchMarketFiles, MarketInstallError, marketFolderName, marketSkillName, publishMarketSkill, removeMarketSkill } from './market-install';
import { importGroupOf, importedSkillsRoot, marketSkillsRoot, planLibrarySkills, sharedByDefault } from './plan';

type Imported = { dir: string; from: string; path: string };
type FromMarket = { dir: string; id: string; repo: string; commit: string };
/** `enabled`: the main list's switches, per skill. `shareAll`: each Imported source's switch (every agent, or only its own). */
const libraryKV = new KV<{
  enabled: Record<string, boolean>; folders: string[]; imported: Imported[]; market: FromMarket[]; shareAll: Record<string, boolean>;
}>('skill-library');
const SKILL_FILE_LIMIT = 1024 * 1024;

const real = (path: string) => fs.realpath(path).catch(() => path);


/**
 * #1800 资源库 → 技能(见 `@shared/skill-library`)。存的只有四样:主列表每个技能的开关、Imported 每个来源的开关、人加的文件夹、
 * 导入来的那几份的来处;
 * 技能本身每次现读 —— 引用的就是原件,没有第二份状态会过期。
 */
class SkillLibraryService {
  constructor(private readonly onProblem: (message: string) => void = (message) => log.warn({ message }, 'skill library: left out')) {}

  /**
   * Every harness's own user-level folders, then folders the person added, then imports. One folder read by several
   * harnesses (`~/.agents/skills`) is one row with all its readers. Imported rows carry their source (`group`) and that
   * source's switch; a source nobody switched keeps to itself when it is a harness (`sharedByDefault`).
   */
  async list(): Promise<LibrarySkill[]> {
    const enabled = (await libraryKV.get('enabled')) ?? {};
    const shareAll = (await libraryKV.get('shareAll')) ?? {};
    const harnesses = new Set(listPlugins().map((plugin) => plugin.metadata.id));
    const rows = new Map<string, LibrarySkill>();
    const put = async (folder: SkillFolder, source: LibrarySkill['source']) => {
      const id = await real(folder.dir);
      const known = rows.get(id);
      if (known) {
        if (known.source.kind === 'harness' && source.kind === 'harness') {
          for (const reader of source.readers) if (!known.source.readers.includes(reader)) known.source.readers.push(reader);
        }
        return;
      }
      rows.set(id, { id, ...folder, source, enabled: enabled[id] ?? true });
    };
    for (const plugin of listPlugins()) {
      const providerId = plugin.metadata.id;
      let dirs: Awaited<ReturnType<typeof harnessSkillDirs>>;
      try { dirs = await harnessSkillDirs(providerId); }
      catch (error) { this.onProblem(`${providerId}: skill folders unavailable: ${(error as Error).message}`); continue; }
      for (const { dir, scope } of dirs.dirs) {
        for (const folder of readHarnessSkills(dir, dirs.builtIn, this.onProblem)) {
          await put(folder, { kind: 'harness', readers: [providerId], root: dir, shared: scope === 'home' });
        }
      }
    }
    for (const path of (await libraryKV.get('folders')) ?? []) {
      const parent = join(path, '..');
      const folder = readHarnessSkills(parent, [], this.onProblem).find((one) => one.dir === path);
      if (folder) await put(folder, { kind: 'folder', path });
      else this.onProblem(`added skill folder is gone or has no valid SKILL.md: ${path}`);
    }
    const imported = (await libraryKV.get('imported')) ?? [];
    for (const folder of readHarnessSkills(importedSkillsRoot(), [], this.onProblem)) {
      const record = imported.find((row) => row.dir === folder.dir);
      await put(folder, { kind: 'imported', from: record?.from ?? 'unknown', path: record?.path ?? folder.dir });
    }
    const market = (await libraryKV.get('market')) ?? [];
    for (const folder of readHarnessSkills(marketSkillsRoot(), [], this.onProblem)) {
      const record = market.find((row) => row.dir === folder.dir);
      if (record) await put(folder, { kind: 'market', id: record.id, repo: record.repo, commit: record.commit });
      else this.onProblem(`market skill without its record: ${folder.dir}`);
    }
    // The source is known once every reader of a folder is in (a shared home folder is found once per harness).
    return [...rows.values()].map((row) => {
      const group = importGroupOf(row.source);
      return group === undefined ? row : { ...row, group, enabled: shareAll[group] ?? sharedByDefault(group, harnesses) };
    });
  }

  /** An Imported source's switch: its skills go to every agent, or only to its own. */
  async setShared(group: string, value: boolean): Promise<void> {
    if (!(await this.list()).some((skill) => skill.group === group)) throw new Error(`No Imported source: ${group}`);
    await libraryKV.setOrThrow('shareAll', { ...((await libraryKV.get('shareAll')) ?? {}), [group]: value });
  }

  /** One SKILL.md, read only, from a folder the caller already proved is a skill it lists (`dirs`). */
  async readSkill(dir: string, dirs: ReadonlySet<string>): Promise<string> {
    if (!dirs.has(dir)) throw new Error(`Not a listed skill: ${dir}`);
    const file = join(dir, 'SKILL.md');
    const { size } = await fs.stat(file);
    if (size > SKILL_FILE_LIMIT) throw new Error(`SKILL.md is larger than ${SKILL_FILE_LIMIT} bytes: ${file}`);
    return fs.readFile(file, 'utf8');
  }

  /** A main-list skill's own switch (an Imported one follows its source: `setShared`). */
  async setEnabled(id: string, value: boolean): Promise<void> {
    if (!(await this.list()).some((skill) => skill.id === id && skill.group === undefined)) throw new Error(`Not a main-list skill: ${id}`);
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
    } else if (skill.source.kind === 'market') {
      await removeMarketSkill(marketSkillsRoot(), skill.dir, skill.id);
      await libraryKV.setOrThrow('market', ((await libraryKV.get('market')) ?? []).filter((row) => row.dir !== skill.dir));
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

  /**
   * Install skills.sh skill `id` at `commit` (the version the person looked at) from the skill market: this computer
   * fetches the files itself and publishes them under the market root. The same skill again (another commit) is an
   * update; another market skill of the same name is replaced only with `replace`; a same-named skill from anywhere
   * else is never touched (`name_taken`).
   */
  async installFromMarket(id: string, commit: string, replace = false): Promise<LibrarySkill> {
    const got = await fetchMarketFiles(id, commit);
    const name = marketSkillName(got.files);
    const target = join(marketSkillsRoot(), marketFolderName(name));
    // Two names can share a folder (`a/b`, `a-b`): what sits in the target counts as the same skill.
    const same = (await this.list()).filter((skill) => skill.name === name || skill.dir === target);
    const foreign = same.find((skill) => skill.source.kind !== 'market');
    if (foreign) throw new MarketInstallError('name_taken', `${name} (${foreign.source.kind})`);
    if (!replace && same.some((skill) => skill.source.kind === 'market' && skill.source.id !== id)) throw new MarketInstallError('name_taken', `${name} (market)`);
    // Publish first: a failed write leaves the installed skill as it was. The one in `target` is replaced by publishing.
    await publishMarketSkill(target, got.files);
    for (const old of same) if (old.dir !== target) await this.remove(old.id);
    const repo = id.split('/').slice(0, 2).join('/');
    await libraryKV.setOrThrow('market', [...((await libraryKV.get('market')) ?? []).filter((row) => row.dir !== target), { dir: target, id, repo, commit }]);
    const installed = (await this.list()).find((skill) => skill.dir === target);
    if (!installed) throw new Error(`Installed skill is not in the library: ${target}`);
    return installed;
  }

  /** Data import records where a copy came from, so the row can say it. */
  async recordImported(rows: readonly Imported[]): Promise<void> {
    const kept = ((await libraryKV.get('imported')) ?? []).filter((row) => !rows.some((one) => one.dir === row.dir));
    await libraryKV.setOrThrow('imported', [...kept, ...rows]);
  }

  /**
   * What goes into one session of `providerId` working in `projectDir` (`planLibrarySkills`): the main list's enabled
   * skills and the Imported sources it may have, minus every name this harness already reads itself there. One per name.
   */
  async forSession(providerId: string, projectDir?: string): Promise<{ skills: LibrarySkill[]; own: string[] }> {
    const dirs = await harnessSkillDirs(providerId, projectDir ? { projectDir } : {});
    const own = new Set<string>();
    for (const { dir } of dirs.dirs) for (const folder of readHarnessSkills(dir, dirs.builtIn)) own.add(folder.name);
    const sources = (await currentAgentPolicy())?.skillSources;
    const library = await this.list();
    const skills = planLibrarySkills(sources ? library.filter(skill => sources.includes(skill.source.kind)) : library, own, providerId);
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
