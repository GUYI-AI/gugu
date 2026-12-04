import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createAttachmentUploads } from './attachment-uploads';

const io = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: (...args: Parameters<typeof fs.open>) => { io.opened.push(String(args[0])); return fs.open(...args); } };
});

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'gugu-upload-recovery-')); roots.push(root);
  let now = 1;
  const spec = { uploadId: 'upload-1234', itemId: 'item-1234', name: 'a.txt', size: 4, sha256: hash('data') };
  const uploads = createAttachmentUploads({ now: () => now, maxAgeMs: 100 });
  return { root, spec, uploads, expire: () => { now = 200; } };
}

it('an unrelated corrupt upload receipt does not prevent a new attachment', async () => {
  const r = await fixture();
  const dir = path.join(r.root, '.gugu/attachments/.incoming/broken-1234');
  await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'upload.json'), '{broken');
  expect(await r.uploads.begin(r.root, r.spec)).toMatchObject({ state: 'uploading', received: 0 });
  expect(await readFile(path.join(dir, 'upload.json'), 'utf8')).toBe('{broken');
});

it.each(['null', '{"spec":null}', '{"spec":{},"received":0,"state":"uploading","expires":10}'])('reports invalid current metadata (%s) with its upload error code', async content => {
  const r = await fixture();
  const dir = path.join(r.root, '.gugu/attachments/.incoming', r.spec.uploadId);
  await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'upload.json'), content);
  await expect(r.uploads.status(r.root, r.spec)).rejects.toMatchObject({ code: 'invalid_payload' });
});

it('keeps a verified committed file available after its old staging receipt expires', async () => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec);
  await r.uploads.write(r.root, { ...r.spec, offset: 0, data: Buffer.from('data').toString('base64'), chunkSha256: hash('data') });
  await r.uploads.commit(r.root, r.spec); r.expire();
  expect(await r.uploads.status(r.root, r.spec)).toMatchObject({ state: 'committed', received: 4 });
});

it('still expires an unpublished partial upload', async () => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec); r.expire();
  await expect(r.uploads.status(r.root, r.spec)).rejects.toMatchObject({ code: 'upload_expired' });
});

it.each(['uploading', 'committed'] as const)('a sibling sweep deletes an expired %s receipt without reading published bytes; retry recovers', async state => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec);
  await r.uploads.write(r.root, { ...r.spec, offset: 0, data: Buffer.from('data').toString('base64'), chunkSha256: hash('data') });
  await r.uploads.commit(r.root, r.spec);
  const meta = path.join(r.root, '.gugu/attachments/.incoming', r.spec.uploadId, 'upload.json');
  const saved = JSON.parse(await readFile(meta, 'utf8'));
  await writeFile(meta, JSON.stringify({ ...saved, state }));
  r.expire();
  // 新进程首次 begin 会扫过过期回执，随后旧客户端仍应拿到已发布的结果。
  const restarted = createAttachmentUploads({ now: () => 200, maxAgeMs: 100 });
  io.opened.length = 0;
  await restarted.begin(r.root, { ...r.spec, uploadId: 'sibling-1234', itemId: 'sibling-1234' });
  const target = path.join(r.root, '.gugu/attachments', r.spec.itemId, r.spec.name);
  expect(io.opened.filter(file => file === target)).toEqual([]);
  await expect(readFile(meta)).rejects.toMatchObject({ code: 'ENOENT' });
  io.opened.length = 0;
  expect(await restarted.status(r.root, r.spec)).toMatchObject({ state: 'committed', received: 4 });
  expect(io.opened.filter(file => file === target)).toHaveLength(1);
  await expect(readFile(meta)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['begin', 'status', 'commit', 'abort'] as const)('%s recovers a matching published attachment without a receipt', async method => {
  const r = await fixture();
  const target = path.join(r.root, '.gugu/attachments', r.spec.itemId, r.spec.name);
  await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, 'data');
  const result = await r.uploads[method](r.root, r.spec);
  if (method !== 'abort') expect(result).toMatchObject({ state: 'committed', received: 4 });
  expect(await readFile(target, 'utf8')).toBe('data');
  await expect(readFile(path.join(r.root, '.gugu/attachments/.incoming', r.spec.uploadId, 'upload.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['bad', 'evil'])('rejects a published destination with mismatching bytes (%s) without a receipt', async content => {
  const r = await fixture();
  const target = path.join(r.root, '.gugu/attachments', r.spec.itemId, r.spec.name);
  await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, content);
  await expect(r.uploads.status(r.root, r.spec)).rejects.toMatchObject({ code: 'conflict' });
  await expect(r.uploads.begin(r.root, r.spec)).rejects.toMatchObject({ code: 'conflict' });
  expect(await readFile(target, 'utf8')).toBe(content);
});

it('does not bypass a mismatched receipt identity even when the requested target matches', async () => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec);
  const target = path.join(r.root, '.gugu/attachments', r.spec.itemId, r.spec.name);
  await writeFile(target, 'data');
  const meta = path.join(r.root, '.gugu/attachments/.incoming', r.spec.uploadId, 'upload.json');
  const saved = JSON.parse(await readFile(meta, 'utf8'));
  await writeFile(meta, JSON.stringify({ ...saved, spec: { ...saved.spec, uploadId: 'different-upload' } }));
  await expect(r.uploads.status(r.root, r.spec)).rejects.toMatchObject({ code: 'invalid_payload' });
});

it('a missing published target does not restart a committed receipt', async () => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec);
  const meta = path.join(r.root, '.gugu/attachments/.incoming', r.spec.uploadId, 'upload.json');
  const saved = JSON.parse(await readFile(meta, 'utf8'));
  await writeFile(meta, JSON.stringify({ ...saved, state: 'committed', received: 4 }));
  await expect(r.uploads.status(r.root, r.spec)).rejects.toMatchObject({ code: 'upload_lost' });
  await expect(r.uploads.begin(r.root, r.spec)).rejects.toMatchObject({ code: 'upload_lost' });
  expect(JSON.parse(await readFile(meta, 'utf8')).state).toBe('committed');
});

it('cleanup keeps an unexpired partial receipt resumable', async () => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec);
  const restarted = createAttachmentUploads({ now: () => 50, maxAgeMs: 100 });
  await restarted.begin(r.root, { ...r.spec, uploadId: 'sibling-1234', itemId: 'sibling-1234' });
  expect(await restarted.status(r.root, r.spec)).toMatchObject({ state: 'uploading', received: 0 });
});

it('a sibling sweep still removes expired unpublished data', async () => {
  const r = await fixture(); await r.uploads.begin(r.root, r.spec);
  const restarted = createAttachmentUploads({ now: () => 200, maxAgeMs: 100 });
  await restarted.begin(r.root, { ...r.spec, uploadId: 'sibling-1234', itemId: 'sibling-1234' });
  await expect(restarted.status(r.root, r.spec)).rejects.toMatchObject({ code: 'upload_lost' });
});
