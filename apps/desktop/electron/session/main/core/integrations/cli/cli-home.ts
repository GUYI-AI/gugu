import { lstatSync, mkdirSync, readlinkSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { InstalledCliTool } from './cli-tool-installer';
import type { CliToolRecipe } from './cli-tools';

/**
 * The environment that keeps a tool's sign-in in Gugu's own folder. Every run of a tool takes it from here, our own
 * calls and the launcher an agent types alike, so a tool home is ready before the tool starts in it.
 */
export function cliHomeEnv(recipe: CliToolRecipe, installed: InstalledCliTool): Record<string, string> {
  const env = recipe.env(installed.homeDir);
  if (env.HOME && process.platform === 'darwin') linkLoginKeychains(env.HOME);
  return env;
}

// @@@keychain follows HOME - macOS looks for the login keychain under $HOME/Library/Keychains. A tool run with another
// HOME finds none, and saving its key raises the system's "keychain not found" alert, whose default button resets the
// person's keychains. lark-cli and tmeet keep that key in the keychain, so the tool home links to the real folder.
function linkLoginKeychains(home: string): void {
  const real = path.join(os.homedir(), 'Library', 'Keychains');
  if (!statSync(real, { throwIfNoEntry: false })?.isDirectory()) return;
  const link = path.join(home, 'Library', 'Keychains');
  const present = lstatSync(link, { throwIfNoEntry: false });
  if (present) {
    // A real folder here holds keys a tool saved in it; a link left by another account's home is pointed again.
    if (!present.isSymbolicLink() || readlinkSync(link) === real) return;
    unlinkSync(link);
  }
  mkdirSync(path.dirname(link), { recursive: true });
  symlinkSync(real, link);
}
