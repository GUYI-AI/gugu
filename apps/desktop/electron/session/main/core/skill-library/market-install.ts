import { CN_BUILD } from '@gugu/core/shared/region';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { egress } from '@gugu/core/shared/egress';
import { getSupabaseUrl } from '@gugu/core/cloud/config';
import { parse as parseYaml } from 'yaml';
import { SKILL_FRONTMATTER } from '@shared/skill-library';
import { publishImportedSkill } from './publish';

const disk: typeof fs = process.versions.electron ? createRequire(import.meta.url)('original-fs').promises : fs;

/** What the skill-market function hands over for one skill at one commit (gugu-cloud `skill-market?op=files`). */
type MarketFiles = { commit: string; dir: string; files: { path: string; base64: string }[] };

/**
 * A market failure the screens tell apart: `missing` (the source no longer has the skill), `offline` (the market or
 * GitHub could not be reached), `too_large`, `name_taken` (a skill of this name this computer did not get from the
 * market). Device RPC carries only the message, so the kind leads it.
 */
export class MarketInstallError extends Error {
  constructor(readonly kind: 'missing' | 'offline' | 'too_large' | 'name_taken', detail: string) {
    super(`skill-market:${kind}: ${detail}`);
  }
}

export function skillMarketUrl(params: Record<string, string>): string {
  return `${getSupabaseUrl().replace(/\/$/, '')}/functions/v1/skill-market?${new URLSearchParams(params)}`;
}

/** The skill's files at `commit`, fetched by this computer itself (an install on another computer runs there). */
export async function fetchMarketFiles(id: string, commit: string,
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response> = (url, init) => egress.fetch(url, init)): Promise<MarketFiles> {
  if (CN_BUILD) throw new MarketInstallError('missing', 'the China build has no skill market');
  let response: Response;
  try {
    response = await fetch(skillMarketUrl({ op: 'files', id, commit }), { signal: AbortSignal.timeout(120_000) });
  } catch (error) {
    throw new MarketInstallError('offline', (error as Error).message);
  }
  const body = await response.json().catch(() => null) as (MarketFiles & { error?: string }) | null;
  if (response.status === 404 && body?.error === 'missing') throw new MarketInstallError('missing', id);
  if (response.status === 413) throw new MarketInstallError('too_large', id);
  if (!response.ok || !body || !Array.isArray(body.files)) throw new MarketInstallError('offline', `HTTP ${response.status}`);
  return body;
}

/**
 * The `name` a fetched skill's SKILL.md gives itself (the library lists it by that name). A SKILL.md without a name or
 * a description is not a skill the library would list: refused before anything is written.
 */
export function marketSkillName(files: MarketFiles['files']): string {
  const md = files.find((file) => file.path === 'SKILL.md');
  const parsed: unknown = md && parseYaml(SKILL_FRONTMATTER.exec(Buffer.from(md.base64, 'base64').toString('utf8'))?.[1] ?? '');
  const front = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  const text = (key: string) => typeof front[key] === 'string' ? (front[key] as string).trim() : '';
  if (!text('name') || !text('description')) throw new MarketInstallError('missing', 'SKILL.md has no name or description');
  return text('name');
}

/** A path inside the skill folder, never outside it or absolute. */
function safePath(path: string): string {
  const clean = normalize(path);
  if (!path || isAbsolute(path) || clean.split(/[\\/]/).some((part) => part === '..' || part === '')) throw new Error(`Unsafe path in skill: ${path}`);
  return clean;
}

/** The folder a market skill gets in the market root: its name, made safe for every file system. */
export function marketFolderName(name: string): string {
  const folder = name.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^\.+/, '').slice(0, 100);
  if (!folder) throw new Error(`No folder name for skill: ${name}`);
  return folder;
}

/**
 * Write `files` as the skill at `target` (replacing what is there), through the same atomic publication imports use.
 * An update drops the hidden copy the old link pointed at once the new one is in place.
 */
export async function publishMarketSkill(target: string, files: MarketFiles['files']): Promise<void> {
  marketSkillName(files);
  const old = await disk.realpath(target).catch(() => null);
  // Staged under a link of its own, then moved onto `target`: until the files are all written, the old skill stays.
  const link = join(dirname(target), `.gugu-link-${randomUUID()}`);
  await publishImportedSkill(link, async (temporary) => {
    for (const file of files) {
      const path = join(temporary, safePath(file.path));
      await disk.mkdir(dirname(path), { recursive: true });
      await disk.writeFile(path, Buffer.from(file.base64, 'base64'));
    }
  });
  await disk.rm(target, { recursive: true, force: true });
  await disk.rename(link, target);
  if (old && old !== target && dirname(old) === await disk.realpath(dirname(target))) await disk.rm(old, { recursive: true, force: true });
}

/** Remove a published market skill: the link and the hidden copy it points at, both inside `root` only. */
export async function removeMarketSkill(root: string, dir: string, real: string): Promise<void> {
  // `real` is a realpath: compare it with the root's own, which differs when GUGU_HOME sits behind a link.
  const realRoot = await disk.realpath(root);
  for (const [path, under] of [[dir, root], [real, realRoot]] as const) {
    if (!path.startsWith(under + sep)) throw new Error(`Refusing to delete outside ${under}: ${path}`);
    await disk.rm(path, { recursive: true, force: true });
  }
}
