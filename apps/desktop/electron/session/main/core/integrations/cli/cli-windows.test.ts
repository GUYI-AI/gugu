import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, chmod } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cliToolRecipe } from './cli-tools';
import { ensureCliTool, installedCliTool } from './cli-tool-installer';
import { publishCliLauncher, removeCliLauncher } from './cli-integrations';
import { removeCliCredentials } from './cli-credentials';
import { FEISHU_BINARY_SHA256 } from './feishu-cli';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const arch = Object.getOwnPropertyDescriptor(process, 'arch')!;
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'gugu-windows-cli-'));
  vi.stubEnv('GUGU_HOME', path.join(root, 'account with spaces %'));
  vi.stubEnv('GUGU_CLOUD_COMPUTER', '0');
});
afterEach(async () => {
  Object.defineProperty(process, 'platform', platform); Object.defineProperty(process, 'arch', arch);
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});
const windows = (cpu: 'x64' | 'arm64' = 'x64') => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  Object.defineProperty(process, 'arch', { value: cpu });
};
async function archive(name: string, files: Record<string, string | Buffer>): Promise<Buffer> {
  const source = path.join(root, name);
  for (const [file, bytes] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(source, file)), { recursive: true });
    await writeFile(path.join(source, file), bytes);
  }
  const file = path.join(root, `${name}.tgz`);
  execFileSync('tar', ['-czf', file, '-C', source, ...new Set(Object.keys(files).map(file => file.split('/')[0]!))]);
  return readFile(file);
}

it.each([['dws', 'x64'], ['dws', 'arm64'], ['wecom-cli', 'x64']] as const)('installs the verified Windows %s %s executable and Skills without vendor install scripts', async (tool, cpu) => {
  const program = Buffer.from('MZ-Windows-test-program');
  const recipe = cliToolRecipe(tool, 'win32');
  let pkg: Buffer;
  if (tool === 'dws') {
    const zip = new JSZip(); zip.file('dws.exe', program);
    const binary = await zip.generateAsync({ type: 'nodebuffer' });
    const skills = new JSZip(); skills.file('mono/SKILL.md', 'DWS instructions');
    pkg = await archive('npm', {
      [`package/assets/dws-windows-${cpu === 'x64' ? 'amd64' : cpu}.zip`]: binary,
      'package/assets/checksums.txt': `${createHash('sha256').update(binary).digest('hex')}  dws-windows-${cpu === 'x64' ? 'amd64' : cpu}.zip\n`,
      'package/assets/dws-skills.zip': await skills.generateAsync({ type: 'nodebuffer' }),
    });
  } else pkg = await archive('npm', { 'package/bin/wecom-cli.exe': program });
  const skills = await archive('skills', { 'source/skills/wecomcli-basic/SKILL.md': 'WeCom instructions' });
  const original = recipe.binaryPackage(`win32-${cpu}`);
  vi.spyOn(recipe, 'binaryPackage').mockReturnValue({ ...original, integrity: `sha512-${createHash('sha512').update(pkg).digest('base64')}` });
  const fetch = vi.fn(async (url: string) => {
    if (url.includes('codeload.github.com')) return new Response(new Uint8Array(skills));
    if (url === 'https://example.test/package.tgz') return new Response(new Uint8Array(pkg));
    return Response.json({ dist: { tarball: 'https://example.test/package.tgz' } });
  });
  vi.stubGlobal('fetch', fetch); windows(cpu);
  const installed = await ensureCliTool(tool);
  expect(installed.binPath.endsWith(`${recipe.bin}.exe`)).toBe(true);
  expect(await readFile(installed.binPath)).toEqual(program);
  expect(await readFile(path.join(installed.skillsDir, tool === 'dws' ? 'dws/SKILL.md' : 'wecomcli-basic/SKILL.md'), 'utf8')).toContain('instructions');
  await publishCliLauncher(recipe, installed);
  const dir = path.join(process.env.GUGU_HOME!, 'integration-tools/bin');
  const cmd = await readFile(path.join(dir, `${recipe.bin}.cmd`), 'utf8');
  const ps = await readFile(path.join(dir, `${recipe.bin}.ps1`), 'utf8');
  expect(cmd).toContain('setlocal DisableDelayedExpansion'); expect(cmd).toContain('spaces %%');
  expect(cmd).toContain('.exe" %*'); expect(ps).toContain('.exe\' @args');
  if (tool === 'dws') {
    expect(cmd).toContain('DWS_KEYCHAIN_DIR='); expect(ps).toContain('$env:DWS_CONFIG_DIR=');
    expect(recipe.env(installed.homeDir).USERPROFILE).toBe(installed.homeDir);
  }
  await removeCliLauncher(recipe);
  await expect(readFile(path.join(dir, `${recipe.bin}.cmd`))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(path.join(dir, `${recipe.bin}.ps1`))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each([['tmeet', 'x64'], ['tmeet', 'arm64'], ['wecom-cli', 'arm64']] as const)('rejects Windows %s %s before download, including an existing cached install', async (tool, cpu) => {
  windows(cpu); const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  const marker = path.join(path.dirname(installedCliTool(tool).binPath), '..', '.complete');
  await mkdir(path.dirname(marker), { recursive: true }); await writeFile(marker, 'old cached installation');
  await expect(ensureCliTool(tool)).rejects.toThrow('尚未在这台设备上实现');
  expect(fetch).not.toHaveBeenCalled();
});

it('clears Windows DWS through the isolated vendor reset before deleting its home, and preserves the home on failure', async () => {
  windows(); const installed = installedCliTool('dws');
  await mkdir(path.dirname(installed.binPath), { recursive: true });
  await writeFile(path.join(path.dirname(installed.binPath), '..', '.complete'), installed.version);
  const log = path.join(root, 'reset.json');
  await writeFile(installed.binPath, `#!/bin/sh\nprintf '%s\\n' "$*" "$DWS_KEYCHAIN_DIR" "$DWS_CONFIG_DIR" > '${log}'\nexit 1\n`);
  await chmod(installed.binPath, 0o755);
  await mkdir(installed.homeDir, { recursive: true }); await writeFile(path.join(installed.homeDir, 'sentinel'), 'keep on error');
  await expect(removeCliCredentials('dws')).rejects.toThrow('登录信息未能清除');
  expect(await readFile(path.join(installed.homeDir, 'sentinel'), 'utf8')).toBe('keep on error');
  expect(await readFile(log, 'utf8')).toContain(`auth reset\n${path.join(installed.homeDir, 'keychain')}\n${path.join(installed.homeDir, '.dws')}`);
  await writeFile(installed.binPath, '#!/bin/sh\nexit 0\n');
  await removeCliCredentials('dws');
  await expect(readFile(path.join(installed.homeDir, 'sentinel'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['x64', 'arm64'] as const)('installs the pinned Windows %s lark-cli release zip and Skills', async cpu => {
  const program = Buffer.from('MZ-lark-test-program');
  const zip = new JSZip(); zip.file('README.md', 'readme'); zip.file('lark-cli.exe', program);
  const release = await zip.generateAsync({ type: 'nodebuffer' });
  const pkg = await archive('npm', { 'package/package.json': '{}' });
  const skills = await archive('skills', { 'source/skills/lark-shared/SKILL.md': 'Feishu instructions' });
  const recipe = cliToolRecipe('lark-cli', 'win32');
  const original = recipe.binaryPackage(`win32-${cpu}`);
  vi.spyOn(recipe, 'binaryPackage').mockReturnValue({ ...original, integrity: `sha512-${createHash('sha512').update(pkg).digest('base64')}` });
  const pinned = FEISHU_BINARY_SHA256[`win32-${cpu}`];
  expect(pinned).toMatch(/^[0-9a-f]{64}$/);
  FEISHU_BINARY_SHA256[`win32-${cpu}`] = createHash('sha256').update(release).digest('hex');
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    if (url.includes('codeload.github.com')) return new Response(new Uint8Array(skills));
    if (url.endsWith('.zip')) return new Response(new Uint8Array(release));
    if (url === 'https://example.test/package.tgz') return new Response(new Uint8Array(pkg));
    return Response.json({ dist: { tarball: 'https://example.test/package.tgz' } });
  }));
  windows(cpu);
  try {
    const installed = await ensureCliTool('lark-cli');
    expect(await readFile(installed.binPath)).toEqual(program);
    expect(await readFile(path.join(installed.skillsDir, 'lark-shared/SKILL.md'), 'utf8')).toContain('instructions');
    expect(urls.some(url => url.endsWith(`lark-cli-${installed.version}-windows-${cpu === 'x64' ? 'amd64' : cpu}.zip`))).toBe(true);
  } finally {
    FEISHU_BINARY_SHA256[`win32-${cpu}`] = pinned;
  }
});

it('clears Windows lark-cli through scoped logout and config removal before deleting its home', async () => {
  windows(); const installed = installedCliTool('lark-cli');
  await mkdir(path.dirname(installed.binPath), { recursive: true });
  await writeFile(path.join(path.dirname(installed.binPath), '..', '.complete'), installed.version);
  const log = path.join(root, 'reset.log');
  await writeFile(installed.binPath, `#!/bin/sh\nprintf '%s %s\\n' "$*" "$LARKSUITE_CLI_CONFIG_DIR" >> '${log}'\n`);
  await chmod(installed.binPath, 0o755);
  // Never configured: Gugu has no app in the registry, nothing to run.
  await mkdir(installed.homeDir, { recursive: true });
  await removeCliCredentials('lark-cli');
  await expect(readFile(log)).rejects.toMatchObject({ code: 'ENOENT' });
  await mkdir(path.join(installed.homeDir, 'config'), { recursive: true });
  await writeFile(path.join(installed.homeDir, 'config', 'config.json'), '{}');
  await removeCliCredentials('lark-cli');
  const config = path.join(installed.homeDir, 'config');
  expect(await readFile(log, 'utf8')).toBe(`auth logout ${config}\nconfig remove ${config}\n`);
  await expect(readFile(path.join(config, 'config.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});
