import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * `~/Gugu` (Windows: `%USERPROFILE%\Gugu`): where an agent works when the person chose no folder, so that a first message
 * never waits for a folder picker. In the home folder itself, ❌ in Documents or Desktop: macOS asks for permission there
 * (and OneDrive moves both on Windows). ASCII, ❌ the app's own name: Codex breaks a non-ASCII path it writes to its
 * config on Windows (session-home-dir.ts).
 */
export async function ensureWorkFolder(home: string): Promise<string> {
  const folder = join(home, 'Gugu');
  // Fails when a file has that name: said to the person, ❌ another name picked in silence.
  await mkdir(folder, { recursive: true });
  return folder;
}
