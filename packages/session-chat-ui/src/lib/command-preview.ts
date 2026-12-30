// A single shell argument can switch quote styles several times. Reject extra
// arguments and operators outside the quoted word instead of losing a command.
function quotedScript(arg: string): string | undefined {
  const piece = /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\(['"])/y;
  let body = '';
  while (piece.lastIndex < arg.length) {
    const match = piece.exec(arg);
    if (!match) return undefined;
    body += match[1] ?? match[3] ?? match[2].replace(/\\(["\\$])/g, '$1');
  }
  return body;
}

/** Display only. Keep the actual request intact for the disclosure and never evaluate shell input. */
export function commandPreview(command: string): string {
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-(?:lc|cl|c)\s+([\s\S]+)$/.exec(command);
  const body = wrapped ? quotedScript(wrapped[1]) : command;
  if (!body) return command;
  const withoutDirectory = body.replace(/^cd[ \t]+(?:--[ \t]+)?(?:'[^'\n]+'|"[^"\n]+"|[\w./~@+-]+)[ \t]*(?:&&|;|\n)\s*/, '');
  const preview = withoutDirectory.replace(/^export[ \t]+PATH=(?:"[^"\n]+"|(?:[^;&\s$]|\$\(cat \.node-version\)|\$)+)[ \t]*(?:&&|;|\n)\s*/, '');
  return preview.trim() || body.trim() || command;
}
