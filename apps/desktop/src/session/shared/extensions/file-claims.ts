import type { FileOpenContext } from './manifest';

/**
 * The claim rule: what a tab claims (`claimedSuffixes`) and whether a claim takes a file (`claimTakes`). manifest.ts
 * checks a tab's `chatFile` with it and re-exports `claimedSuffixes`; file-openers.ts ranks openers with it. Kept apart
 * so neither of those two imports the other.
 */

/**
 * What `tab` claims in `context`: suffixes (`.csv`) and, since 摩擦单 F82, file names (`todo.md`, `todo-*.md`),
 * lowercased — matched and ranked by `fileOpenersFor` (file-openers.ts).
 */
export function claimedSuffixes(
  tab: { opensFiles?: { session?: readonly string[]; chat?: readonly string[] } },
  context: FileOpenContext
): readonly string[] {
  return tab.opensFiles?.[context] ?? [];
}

const patterns = new Map<string, RegExp>();
/** A file-name claim with `*` (any run of characters), as a whole-name match. */
function patternOf(claim: string): RegExp {
  let pattern = patterns.get(claim);
  if (!pattern) {
    pattern = new RegExp(`^${claim.split('*').map((part) => part.replace(/[.+^${}()|[\]\\?-]/g, '\\$&')).join('.*')}$`);
    patterns.set(claim, pattern);
  }
  return pattern;
}

/** Whether a claim takes this file: its suffixes (`suffixesOf`), or its name. */
export function claims(claim: string, name: string, suffixes: ReadonlySet<string>): boolean {
  if (claim.startsWith('.')) return suffixes.has(claim);
  return claim.includes('*') ? patternOf(claim).test(name) : name === claim;
}

/** Lowercased so a claim on `.csv` still matches `REPORT.CSV` on disk. */
export function suffixesOf(filePath: string): string[] {
  const name = filePath.split(/[\\/]/).pop() ?? '';
  const lower = name.toLowerCase();
  const out: string[] = [];
  // Every dot-led tail, so a `.tar.gz` claim and a `.gz` claim both get a chance
  // to match and the longer one can win. A leading dot is a hidden file, not a
  // suffix: `.gitignore` must not read as a claim on `.gitignore` files.
  for (let i = 1; i < lower.length; i += 1) {
    if (lower[i] === '.') out.push(lower.slice(i));
  }
  return out;
}

/** Whether one claim (a suffix or a file name, as a manifest keeps it) takes a file of this name — `fileOpenersFor`'s rule. */
export function claimTakes(claim: string, fileName: string): boolean {
  return claims(claim, (fileName.split(/[\\/]/).pop() ?? '').toLowerCase(), new Set(suffixesOf(fileName)));
}
