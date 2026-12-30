/** Display only. Keep the actual request intact for the disclosure and never evaluate shell input. */
export function commandPreview(command: string): string {
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-(?:lc|cl|c)\s+([\s\S]+)$/.exec(command);
  let body = command;
  if (wrapped) {
    const arg = wrapped[1];
    if (arg.startsWith("'") && arg.endsWith("'")) {
      const inner = arg.slice(1, -1);
      // A literal single quote can be encoded by alternating single and double quotes.
      const parts = inner.split(`'"'"'`);
      if (parts.some(part => part.includes("'"))) return command;
      body = parts.join("'");
    } else if (/^"[^"]+"$/.test(arg)) {
      body = arg.slice(1, -1);
    } else return command;
  }
  const withoutDirectory = body.replace(/^cd[ \t]+(?:--[ \t]+)?(?:'[^'\n]+'|"[^"\n]+"|[\w./~@+-]+)[ \t]*(?:&&|;|\n)\s*/, '');
  const preview = withoutDirectory.replace(/^export[ \t]+PATH=(?:"[^"\n]+"|(?:[^;&\s$]|\$\(cat \.node-version\)|\$)+)[ \t]*(?:&&|;|\n)\s*/, '');
  return preview.trim() || body.trim() || command;
}
