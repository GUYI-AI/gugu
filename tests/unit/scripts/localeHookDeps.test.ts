import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// @@@locale-hook-deps (.eslintrc.cjs): in the session code, a hook that reads translate or calls t lists it, or it keeps
// the words of the language it first ran in after a switch.
type LintMessage = { ruleId: string | null; message: string };
type Linter = { lintText(code: string, options: { filePath: string }): Promise<Array<{ messages: LintMessage[] }>> };
// eslint 8 ships no type declarations; this test needs only lintText.
const { ESLint } = createRequire(import.meta.url)('eslint') as { ESLint: new (options: { cwd: string; useEslintrc: boolean }) => Linter };
const root = fileURLToPath(new URL('../../..', import.meta.url));
const filePath = `${root}apps/desktop/src/session/renderer/features/sessions/example.tsx`;

async function gateMessages(body: string): Promise<string[]> {
  const code = `import { useCallback, useMemo } from 'react';\nexport function Menu({ xs, translate, t, o }: { xs: string[]; translate: (key: string) => string; t: (key: string) => string; o: { translate: string } }) {\n${body}\n  return null;\n}\n`;
  const [result] = await new ESLint({ cwd: root, useEslintrc: true }).lintText(code, { filePath });
  return result!.messages.filter((message) => message.ruleId === 'no-restricted-syntax').map((message) => message.message);
}

describe('locale hook deps gate', () => {
  it('rejects a memo that reads translate without listing it, and a callback that calls t without listing it', async () => {
    expect(await gateMessages("  const rows = useMemo(() => xs.map((id) => ({ id, group: translate('agentsPage.installed') })), [xs]);"))
      .toEqual([expect.stringContaining('reads translate but does not list it')]);
    expect(await gateMessages("  const copy = useCallback(() => t('task.copyFailed'), []);"))
      .toEqual([expect.stringContaining('calls t but does not list it')]);
  });

  it('accepts listed translators, a property or key that only shares the name, and hooks that do not translate', async () => {
    expect(await gateMessages([
      "  const a = useMemo(() => xs.map((id) => translate(id)), [xs, translate]);",
      "  const b = useCallback(() => t('k'), [t]);",
      "  const c = useMemo(() => o.translate, [o]);",
      "  const d = useMemo(() => ({ translate: 1 }), []);",
      "  const e = useMemo(() => xs.length, [xs]);",
    ].join('\n'))).toEqual([]);
  });
});
