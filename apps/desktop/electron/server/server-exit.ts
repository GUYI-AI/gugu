/** Exit meanings shared by the server and its service managers. */
/**
 * The command line does not know this command. Servers released before this code print 「不认识的命令:<command>」 and exit 2,
 * the code of every usage error, so a desktop app asking one of those for `link` or `protocol` still has to read that
 * sentence (ssh-install/logic.ts unknownCommandLine). For a command added from now on, this code alone says "too old".
 */
export const EXIT_UNKNOWN_COMMAND = 64
export const EXIT_RESTART = 75
export const EXIT_CONFIG = 78
export const EXIT_SIGNED_OUT = 79

/** The compatibility run-account command shares main but remains under its old supervisor. */
export function isSingleServerRun(): boolean {
  return process.env.GUGU_SERVER_MODE === '1' && (process.argv.at(2) === undefined || process.argv.at(2) === 'run')
}
