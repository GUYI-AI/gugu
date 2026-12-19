/**
 * The language of a code block whose fence names none, read from its text, so its head always says one (Obsidian's
 * way): the fence's own language when it names one, else this, else `text`. Kept to plain rules a person can predict
 * and on the safe side: a block these rules do not clearly recognise is `text`, never a guess.
 */

/** Commands a shell block opens with. Only its first word is read, and only when more than that one word is there. */
const SHELL_COMMANDS = new Set([
  'apt', 'apt-get', 'brew', 'cargo', 'cat', 'cd', 'chmod', 'chown', 'cp', 'curl', 'docker', 'echo', 'find',
  'gh', 'git', 'go', 'grep', 'kill', 'kubectl', 'ln', 'ls', 'make', 'mkdir', 'mv', 'node', 'npm', 'npx', 'pip', 'pip3',
  'pnpm', 'ps', 'python', 'python3', 'rm', 'rsync', 'scp', 'sed', 'ssh', 'su', 'sudo', 'systemctl', 'tail', 'tar',
  'tmux', 'touch', 'wget', 'yarn',
]);

/** A line that reads as a sentence: words ending in a full stop, a question or an exclamation. */
const PROSE_LINE = /[A-Za-z\u4e00-\u9fff][.!?\u3002\uff01\uff1f]$/;

const TS_MARKERS = /^\s*(?:export\s+)?(?:interface\s+\w+|type\s+\w+\s*(?:<[^>]*>)?\s*=|enum\s+\w+)|\b(?:const|let|var|function|readonly)\b[^\n]*?:\s*(?:string|number|boolean|void|unknown|any|never|Record<|Promise<|\w+\[\])|\)\s*:\s*\w+[^\n]*\{\s*$/m;
const JS_MARKERS = /^\s*(?:import\s[^\n]*\sfrom\s+['"]|export\s+(?:default\s+)?(?:function|const|class|let)\b|(?:const|let|var)\s+\w+\s*=|function\s+\w+\s*\()/m;
const PYTHON_MARKERS = /^\s*(?:def\s+\w+\s*\(|class\s+\w+\s*[(:]|from\s+[\w.]+\s+import\s|import\s+[\w.]+\s*$|if\s+__name__\s*==)/m;
const HTML_OPEN = /^\s*<(?:!doctype\s+html|html|head|body|div|span|p|a|ul|ol|li|table|section|template|svg)\b[^>]*>/i;

/** `bash`, `json`, `ts`, `js`, `python`, `html`, `diff`, or `text` when none of them is clear. */
export function inferCodeLanguage(code: string): string {
  const text = code.replace(/\n$/, '');
  const lines = text.split('\n').filter((line) => line.trim());
  if (lines.length === 0) return 'text';
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed) && json(trimmed)) return 'json';
  if (lines.some((line) => /^@@ .* @@/.test(line)) && lines.some((line) => /^(?:\+\+\+|---) /.test(line))) return 'diff';
  if (shell(lines)) return 'bash';
  if (TS_MARKERS.test(text)) return 'ts';
  if (JS_MARKERS.test(text)) return 'js';
  if (PYTHON_MARKERS.test(text)) return 'python';
  if (HTML_OPEN.test(text) && /<\/\w+>\s*$/.test(trimmed)) return 'html';
  return 'text';
}

function json(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** A shebang; or every line a prompt (`$ `); or a known command with something after it, and no line of prose. */
function shell(lines: readonly string[]): boolean {
  if (lines[0]!.startsWith('#!') || /^export\s+[A-Za-z_]\w*=/.test(lines[0]!)) return true;
  if (lines.every((line) => line.startsWith('$ '))) return true;
  const words = lines[0]!.trim().split(/\s+/);
  if (!SHELL_COMMANDS.has(words[0]!)) return false;
  if (words.length < 2 && lines.length < 2) return false;
  return !lines.some((line) => PROSE_LINE.test(line.trim()));
}
