/**
 * A backslash inside a Windows path is a separator. CommonMark reads `\` before punctuation as an escape and drops it, so
 * `%USERPROFILE%\.codex` was shown as `%USERPROFILE%.codex`, a path that does not exist.
 *
 * Only a path written from its root counts (`C:\`, `%NAME%\`, `$env:NAME\`, `~\`), up to the first space. Everywhere else
 * `\` escapes as before (`snake\_case`, `1\.`), and `C:\\dir` still reads as `C:\dir`.
 */
import type { Code, Construct, Extension, TokenizeContext } from 'micromark-util-types';
import type { Processor } from 'unified';

const BACKSLASH = 92;
const ASTERISK = 42;
/** Punctuation a file name starts with, and the `*` of `C:\temp\*`. */
const NAME_START = new Set([...'._-$@#+%~!{*'].map((char) => char.charCodeAt(0)));
const ROOTED_PATH =
  /(?:^|[^\w%$~\\/])(?:[A-Za-z]:|%[A-Za-z_][\w()]*%|\$env:\w+|~)(?:\\[^\\/:*?"<>|`\s，。；：、？！（）「」]+)*$/i;
/** Windows' own limit on a path (MAX_PATH): how far back to look for the root. */
const MAX_PATH = 260;

function inWindowsPath(context: TokenizeContext): boolean {
  const end = context.now();
  let start = end;
  for (let i = context.events.length - 1; i >= 0 && end.offset - start.offset < MAX_PATH; i -= 1) {
    const at = context.events[i]![1].start;
    if (at.offset < start.offset) start = at;
  }
  return ROOTED_PATH.test(context.sliceSerialize({ start, end }));
}

const pathSeparator: Construct = {
  name: 'windowsPathSeparator',
  add: 'before',
  tokenize(effects, ok, nok) {
    const inPath = inWindowsPath(this);
    return (code) => {
      if (!inPath) return nok(code);
      effects.enter('data');
      effects.consume(code);
      return name;
    };

    // The name's first character is text too: `C:\_a_\b` has no emphasis.
    function name(code: Code) {
      if (code === null || !NAME_START.has(code)) return nok(code);
      effects.consume(code);
      return code === ASTERISK ? wildcard : done;
    }

    // `**C:\temp\**`: the asterisks close the bold text.
    function wildcard(code: Code) {
      return code === ASTERISK ? nok(code) : done(code);
    }

    function done(code: Code) {
      effects.exit('data');
      return ok(code);
    }
  },
};

const extension: Extension = { text: { [BACKSLASH]: pathSeparator } };

/** Plugin: keep the separators of Windows paths. */
export function remarkWindowsPathBackslash(this: Processor): void {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  (data.micromarkExtensions ??= []).push(extension);
}
