import { join } from 'node:path';
import { agentHomeSegments } from '@gugu/session-core/agents/plugins';
import type { GeneratedArtifact, SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';

/**
 * `configRoot.homeSwap`: a harness that finds its root only through `HOME` runs with `HOME` = Gugu's home for it (the
 * shadow home), and the shells it starts get the real `HOME` back. One implementation for every such harness.
 *
 * ## Why the swap is inside the command line, never in the spawn environment
 *
 * Gugu starts a terminal leg through the person's shell (`$SHELL -c '<command line>'`, and again inside tmux). With
 * `HOME` in the spawn environment those outer shells would read the shadow home's `.zshenv`, which puts the real
 * `HOME` back, and the harness would run in the person's own root after all. So `HOME` changes for the harness's one
 * process only, innermost: `/bin/sh -c <homeSwapLaunchScript> <program> <args…>`.
 *
 * ## Giving the real HOME back to the agent's shells
 *
 * The harness runs commands in the person's `$SHELL`, and they inherit its environment, so `HOME` would be the shadow
 * home: git would miss its global configuration, and files made under `~` would land in Gugu's directory. Each shell
 * puts it back in the file it reads at start:
 *  · zsh reads `$ZDOTDIR/.zshenv` (any zsh, `zsh -c` included). The launcher points `ZDOTDIR` at the shadow home;
 *    that `.zshenv` restores `HOME` and `ZDOTDIR`, then reads the person's own `.zshenv`, and zsh reads `.zprofile` /
 *    `.zshrc` from the restored `ZDOTDIR` as always. Measured (zsh 5.9, macOS): `$HOME`, `git config --global` and
 *    files under `~` were the person's.
 *  · a non-interactive bash sources `$BASH_ENV` (bash manual, INVOCATION); same restore, then the person's own
 *    `BASH_ENV`, if any.
 *  · other shells (fish, nu) are not covered: their commands see the shadow home.
 * The restore only runs when `GUGU_REAL_HOME` is set, which only this launcher does.
 *
 * The links that keep the person's keychains, `.ssh` and git configuration in the shadow home are made by the host
 * when it prepares a home the harness runs in (`linkPersonHome`: the managed one, an account's own), not here.
 */
export const HOME_RESTORE_ZSHENV = '.zshenv';
export const HOME_RESTORE_BASH_ENV = '.gugu-restore-home.sh';

const RESTORE_HOME_BODY = [
  'if [ -n "${GUGU_REAL_HOME:-}" ]; then',
  '  export HOME="$GUGU_REAL_HOME"',
  '  if [ -n "${GUGU_REAL_ZDOTDIR+x}" ]; then export ZDOTDIR="$GUGU_REAL_ZDOTDIR"; else unset ZDOTDIR; fi',
  '  if [ -n "${GUGU_REAL_BASH_ENV+x}" ]; then export BASH_ENV="$GUGU_REAL_BASH_ENV"; else unset BASH_ENV; fi',
];

const ZSHENV_CONTENT = [
  '# Written by Gugu: a harness Gugu runs with its own HOME starts this zsh; the real HOME comes back here, then',
  "# the person's own .zshenv is read. Gugu rewrites this file at every start; the person's .zshenv is untouched.",
  ...RESTORE_HOME_BODY,
  '  [ -r "${ZDOTDIR:-$HOME}/.zshenv" ] && . "${ZDOTDIR:-$HOME}/.zshenv"',
  'fi',
  '',
].join('\n');

const BASH_ENV_CONTENT = [
  "# Written by Gugu: the real HOME comes back for a non-interactive bash a harness started, then the person's own",
  '# BASH_ENV is read.',
  ...RESTORE_HOME_BODY,
  '  if [ -n "${BASH_ENV:-}" ] && [ -r "$BASH_ENV" ]; then . "$BASH_ENV"; fi',
  'fi',
  '',
].join('\n');

/**
 * The launcher (`/bin/sh -c <this> <program> <args…>`). The shadow home comes from the variable the host computed for
 * the harness (`envVar`, from its `configRoot.env`): its value, or that value without a trailing `/<suffix>` (`GEMINI_HOME` = `<shadow>/.gemini`).
 * A missing or misshapen value fails loudly; never the person's real HOME, which would be their own configuration.
 */
export function homeSwapLaunchScript(envVar: string, suffix?: string): string {
  const shadow = suffix
    ? [
        `case "\${${envVar}:-}" in */${suffix}) ;; *) echo "gugu: ${envVar} must point at the Gugu-managed ${suffix} (got '\${${envVar}:-}')" >&2; exit 64;; esac`,
        `shadow="\${${envVar}%/${suffix}}"`,
      ]
    : [
        `[ -n "\${${envVar}:-}" ] || { echo "gugu: ${envVar} must name the Gugu-managed home" >&2; exit 64; }`,
        `shadow="\${${envVar}}"`,
      ];
  return [
    ...shadow,
    'export GUGU_REAL_HOME="$HOME"',
    'if [ -n "${ZDOTDIR+x}" ]; then export GUGU_REAL_ZDOTDIR="$ZDOTDIR"; fi',
    'if [ -n "${BASH_ENV+x}" ]; then export GUGU_REAL_BASH_ENV="$BASH_ENV"; fi',
    `export HOME="$shadow" ZDOTDIR="$shadow" BASH_ENV="$shadow/${HOME_RESTORE_BASH_ENV}"`,
    'exec "$0" "$@"',
  ].join('\n');
}

/** The shadow home of a managed harness, from the bundle's `GUGU_HOME` (same layout as `resolveAgentHome`). */
export function shadowHomeOf(bundle: SessionCapabilityBundle, providerId: string, userPath: string): string {
  const guguHome = bundle.env.GUGU_HOME?.trim();
  if (!guguHome) throw new Error(`${providerId} session adapter requires bundle.env.GUGU_HOME`);
  return join(guguHome, ...agentHomeSegments(providerId, userPath).slice(0, 2));
}

/** The two files that give the agent's shells the real HOME back, written into the shadow home at every start. */
export function homeRestoreArtifacts(shadowHome: string): GeneratedArtifact[] {
  return [
    { path: join(shadowHome, HOME_RESTORE_ZSHENV), content: ZSHENV_CONTENT, mode: 0o644 },
    { path: join(shadowHome, HOME_RESTORE_BASH_ENV), content: BASH_ENV_CONTENT, mode: 0o644 },
  ];
}
