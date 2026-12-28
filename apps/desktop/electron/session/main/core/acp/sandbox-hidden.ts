import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveGuguHome } from '@gugu/core';
import { app } from 'electron';
import { listPlugins } from '@main/core/agents/plugin-registry';

/**
 * @@@sandbox-hidden - a sandboxed agent reads this computer as the person does, but for sign-in files: the places Claude
 * Code hides by default (code.claude.com/docs/en/sandbox-reference, "Credentials hidden by default"), those an engine
 * declares, and Gugu's folders, where the person's sign-in lies in plain files.
 */
const CREDENTIALS = ['.ssh', '.aws', '.config/gcloud', '.azure', '.okta', '.vault-token', '.terraform.d/credentials.tfrc.json', '.terraformrc', '.gnupg'];
/** What Claude Code leaves readable in `.ssh`. */
const SSH_PUBLIC = /^(known_hosts|allowed_signers|.+\.pub)$/;

async function matching(folder: string, name: RegExp): Promise<string[]> {
  const found = await readdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return []; });
  return found.filter((one) => name.test(one)).map((one) => join(folder, one));
}

/** Gugu's folders: every channel's on this computer, and this instance's wherever it was put. */
async function guguFolders(home: string): Promise<string[]> {
  const { GUGU_MACHINE_HOME: machine, GUGU_SERVER_HOME: server, XDG_CONFIG_HOME } = process.env;
  const appData = process.platform === 'darwin' ? join(home, 'Library/Application Support') : XDG_CONFIG_HOME || join(home, '.config');
  // A desktop account's server home lies in the window's data folder, beside every account's.
  const data = server && machine ? dirname(server) : server;
  return [resolveGuguHome(process.env), app.getPath('userData'), ...[machine, data].filter((folder) => folder !== undefined),
    ...await matching(home, /^\.gugu/), ...await matching(appData, /^@?gugu/i)];
}

/** Where each engine keeps the person's own sign-in; `env` may have moved its folder. */
const engineSignIns = (env: Record<string, string | undefined>, home: string): string[] => listPlugins().flatMap((plugin) => {
  const root = plugin.capabilities.sessionBundle.configRoot;
  return root ? root.credentialPaths.map(({ path }) => join(env[root.envVar] || join(home, root.userPath), path)) : [];
});

export async function sandboxHidden(env: Record<string, string | undefined>, home: string): Promise<{ hide: string[]; read: string[] }> {
  return {
    hide: [...CREDENTIALS.map((one) => join(home, one)), ...engineSignIns(env, home), ...await guguFolders(home)],
    read: (await matching(join(home, '.ssh'), SSH_PUBLIC)).slice(0, 100),
  };
}
