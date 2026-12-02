// A hook that keeps a result made with the app's words lists the translator among its inputs.
// The session page's `translate` (use-session-messages.ts) and react-i18next's `t` change identity when the person
// switches language; a useMemo / useCallback / useEffect that reads one and leaves it out of its dependency list keeps
// the words of the language it first ran in (the new-agent engine menu kept 「已安装」 after a switch to English).
// `react-hooks/exhaustive-deps` finds exactly this, but .eslintrc.cjs turns it off for the session code (changing other
// dependency lists there changes behaviour). This runs that same rule over those paths and fails only when the missing
// dependency is `translate` or `t`. An explicit `eslint-disable-next-line react-hooks/exhaustive-deps` is respected.
// `node scripts/checks/locale-hook-deps.mts` prints every finding and exits 1 if there is one.
import { createRequire } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// ESLint 8 ships no types; the slice of its API this check uses.
type LintResult = { filePath: string; messages: { ruleId: string | null; line: number; message: string }[] }
interface Linter {
  lintFiles(patterns: string[]): Promise<LintResult[]>
  lintText(code: string, options: { filePath: string }): Promise<LintResult[]>
}
const { ESLint } = createRequire(import.meta.url)('eslint') as { ESLint: new (options: object) => Linter }

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const TRANSLATORS = new Set(['translate', 't'])
/** The paths .eslintrc.cjs exempts from exhaustive-deps (the session-code override). */
export const SESSION_PATHS = [
  'packages/session-*/**/*.{ts,tsx}',
  'apps/desktop/src/session/**/*.{ts,tsx}',
  'apps/desktop/session-tooling/**/*.{ts,tsx}',
]

export function createLinter(cwd = repoRoot): Linter {
  return new ESLint({
    cwd,
    useEslintrc: false,
    overrideConfig: {
      parser: '@typescript-eslint/parser',
      plugins: ['react-hooks'],
      rules: { 'react-hooks/exhaustive-deps': 'error' },
      ignorePatterns: ['**/node_modules/**', '**/dist/**', '**/storybook-static*/**'],
    },
  })
}

/** The translators an exhaustive-deps message says are missing: `… missing dependencies: 'a', 'b', and 't'. …`. */
export function missingTranslators(message: string): string[] {
  const missing = /missing dependenc(?:y|ies): (.*?)\. Either/.exec(message)?.[1] ?? ''
  return [...missing.matchAll(/'([^']+)'/g)].map(([, name]) => name!).filter((name) => TRANSLATORS.has(name))
}

export function findings(results: readonly LintResult[], cwd = repoRoot): string[] {
  return results.flatMap((result) => result.messages
    .filter((message) => message.ruleId === 'react-hooks/exhaustive-deps')
    .flatMap((message) => missingTranslators(message.message).map((name) =>
      `${relative(cwd, result.filePath)}:${message.line} ${name} is read but not listed: the hook keeps the words of the language it ran in`)))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = findings(await createLinter().lintFiles(SESSION_PATHS))
  for (const line of found) console.error(line)
  console.log(`locale-hook-deps: ${found.length} finding(s)`)
  process.exit(found.length ? 1 : 0)
}
