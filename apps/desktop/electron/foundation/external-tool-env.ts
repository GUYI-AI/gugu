/**
 * Env overrides for any shell we spawn purely to *capture* the user's environment.
 *
 * A capture shell is started with `-lic`, so it sources the user's rc files. Those rc files
 * routinely do things that are fine for a human terminal and wrong for a 5-second probe:
 * oh-my-zsh checks for updates, the tmux plugin re-attaches a session. Both stall the probe
 * until it times out. Setting these makes the rc files skip that work.
 *
 * Lives here rather than next to a single caller because both the local login-shell probe
 * (electron/shellPath.ts) and the remote SSH capture (core/ssh/.../remote-shell-profile.ts)
 * need the identical set — one definition, no drift.
 */
export const SHELL_ENV_CAPTURE_GUARD: Record<string, string> = {
  DISABLE_AUTO_UPDATE: 'true',
  ZSH_TMUX_AUTOSTART: 'false',
  ZSH_TMUX_AUTOSTARTED: 'true',
};

const APPIMAGE_ENV_KEYS = [
  'APPDIR',
  'APPIMAGE',
  'ARGV0',
  'CHROME_DESKTOP',
  'GSETTINGS_SCHEMA_DIR',
  'OWD',
] as const;

const APPIMAGE_PATH_LIKE_ENV_KEYS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS'] as const;

function stripPathLikeAppImageEntries(value: string, appDir?: string): string {
  const separator = process.platform === 'win32' ? ';' : ':';
  const parts = value.split(separator).filter(Boolean);
  if (parts.length === 0) return value;

  const filtered = parts.filter((part) => {
    if (appDir && part.startsWith(appDir)) return false;
    if (part.includes('/tmp/.mount_')) return false;
    return true;
  });

  return filtered.join(separator);
}

export function buildExternalToolEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const appDir = typeof baseEnv.APPDIR === 'string' ? baseEnv.APPDIR : undefined;

  for (const key of APPIMAGE_ENV_KEYS) {
    delete env[key];
  }

  for (const key of APPIMAGE_PATH_LIKE_ENV_KEYS) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    const cleaned = stripPathLikeAppImageEntries(value, appDir);
    if (cleaned.length > 0) env[key] = cleaned;
    else delete env[key];
  }

  for (const key of ['PYTHONHOME', 'PYTHONPATH'] as const) {
    const value = env[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    if ((appDir && value.startsWith(appDir)) || value.includes('/tmp/.mount_')) {
      delete env[key];
    }
  }

  return env;
}
