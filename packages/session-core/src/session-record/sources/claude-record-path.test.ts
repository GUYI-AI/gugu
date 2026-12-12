import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSessionFile } from './claude-jsonl';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe('the Claude record the harness reported itself', () => {
  it('is read as is; not there yet is not found with that path only, ❌ another root searched for the same name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gugu-claude-record-'));
    dirs.push(root);
    const projects = join(root, 'projects');
    const reported = join(projects, '-Users-me-work', 'sess-1.jsonl');
    // A file by the same name elsewhere under the roots is not this session's record once the harness said where it is.
    await mkdir(join(projects, 'other'), { recursive: true });
    await writeFile(join(projects, 'other', 'sess-1.jsonl'), '{}\n');
    const locator = { harness: 'claude' as const, providerSessionId: 'sess-1', roots: [projects], recordPath: reported };
    await expect(resolveSessionFile(locator)).rejects.toMatchObject({ name: 'SessionRecordNotFoundError', searched: [reported] });
    await mkdir(join(projects, '-Users-me-work'));
    await writeFile(reported, '{}\n');
    await expect(resolveSessionFile(locator)).resolves.toBe(reported);
  });

  it('without a reported path, searches the roots as before', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gugu-claude-record-'));
    dirs.push(root);
    const projects = join(root, 'projects');
    await mkdir(join(projects, '-Users-me-work'), { recursive: true });
    await writeFile(join(projects, '-Users-me-work', 'sess-1.jsonl'), '{}\n');
    await expect(resolveSessionFile({ harness: 'claude', providerSessionId: 'sess-1', roots: [projects] }))
      .resolves.toBe(join(projects, '-Users-me-work', 'sess-1.jsonl'));
  });
});
