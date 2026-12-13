import fs from 'node:fs';
import path from 'node:path';
import { noPageDialog, type PageDialog } from '@shared/extensions/app-runtime-protocol';

/** A bundle's scripts read for the static hints: this many files, each up to this size, at most. */
const SCAN_MAX_FILES = 200;
const SCAN_MAX_BYTES = 512 * 1024;

/**
 * What the bundle's own scripts say that will not work, found by reading them — a hint for the author, never a failure:
 * a line is only text, and a comment or a string can look like a call. A static rule is only for a runtime refusal
 * that shows only when a person gets there (审计 A4).
 *
 * 摩擦单 F96 `alert` / `confirm` / `prompt` (called bare or on `window` / `globalThis` / `self`, not as some object's
 * method) do not exist in an App page — a dialog that stops the page would freeze the host, and a phone's sandbox has
 * none — and they sit in click handlers. Said in the runtime's own sentence (L3).
 */
const STATIC_RULES: { test: RegExp; say: (match: RegExpExecArray) => string }[] = [
  {
    test: /(?<![\w$.])(?:window\.|globalThis\.|self\.)?(alert|confirm|prompt)\s*\(/,
    say: (match) => noPageDialog(match[1] as PageDialog),
  },
];

interface StaticHint {
  message: string;
  source: string;
}

/** The static hints for one installed bundle: each with its file and line. */
export function staticHints(rootDir: string): StaticHint[] {
  const hints: StaticHint[] = [];
  for (const rel of scripts(rootDir)) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    } catch {
      continue;
    }
    text.split(/\r?\n/).forEach((raw, index) => {
      const code = raw.trim();
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
      for (const rule of STATIC_RULES) {
        const match = rule.test.exec(raw);
        if (match) hints.push({ message: rule.say(match), source: `${rel}:${index + 1}` });
      }
    });
  }
  return hints;
}

/** The bundle's scripts (.js / .mjs), bundle-relative with `/`, dependencies' folders left out. */
function scripts(rootDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= SCAN_MAX_FILES) return;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.m?js$/.test(entry.name) && fs.statSync(full).size <= SCAN_MAX_BYTES) {
        found.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  };
  walk(rootDir);
  return found.sort();
}
