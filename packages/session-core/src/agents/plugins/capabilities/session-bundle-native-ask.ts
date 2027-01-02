import z from 'zod';
import type { HarnessSessionSurface } from './session-bundle-delivery';

/**
 * How Gugu turns off a harness's own "ask the user a question" tool, so that questions go through
 * session_ask_user (owner, 2026-09). Every surface a harness runs declares one of these; shared code
 * knows the forms, never the harness.
 *
 * - `launch`: arguments and environment of the process.
 * - `file`: a fixed config file written for the session and named by the argument `arg` (`--flag` or `--flag=`).
 * - `config`: the harness's own config writer removes `tools`.
 * - `hook`: the tool stays listed, and a hook refuses each call while `NATIVE_ASK_HOOK_ENV` is set, so a hook file
 *   the user also runs on their own does nothing there.
 * - `reply`: the harness's protocol request `method` is answered with `response`.
 * - `absent`: this surface offers no such tool.
 * - `upstream-blocked`: nothing turns it off; the session_ask_user description names the harness.
 *
 * `launch`, `file`, `hook`'s environment and `reply` are applied by `withNativeAskLaunch`.
 */
export type NativeAskControl =
  | { kind: 'launch'; args?: readonly string[]; env?: Readonly<Record<string, string>>; evidence: string }
  | { kind: 'config'; tools: readonly string[]; evidence: string }
  | { kind: 'hook'; tools: readonly string[]; evidence: string }
  | { kind: 'file'; name: string; content: string; arg: string; evidence: string }
  | { kind: 'reply'; method: string; response: Readonly<Record<string, unknown>>; evidence: string }
  | { kind: 'absent'; evidence: string }
  | { kind: 'upstream-blocked'; evidence: string };

export type NativeAsk = Partial<Record<HarnessSessionSurface, NativeAskControl>>;

const evidence = z.string().min(1);
const tools = z.array(z.string().min(1)).min(1);

const controlSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('launch'),
    args: z.array(z.string().min(1)).optional(),
    env: z.record(z.string().min(1), z.string()).optional(),
    evidence,
  }).strict(),
  z.object({ kind: z.literal('config'), tools, evidence }).strict(),
  z.object({ kind: z.literal('hook'), tools, evidence }).strict(),
  z.object({ kind: z.literal('file'), name: z.string().min(1), content: z.string().min(1), arg: z.string().startsWith('--'), evidence }).strict(),
  z.object({ kind: z.literal('reply'), method: z.string().min(1), response: z.record(z.string(), z.unknown()), evidence }).strict(),
  z.object({ kind: z.literal('absent'), evidence }).strict(),
  z.object({ kind: z.literal('upstream-blocked'), evidence }).strict(),
]);

export const nativeAskSchema = z.object({
  acp: controlSchema.optional(),
  tui: controlSchema.optional(),
  'app-server': controlSchema.optional(),
}).strict();

type Declares = { nativeAsk?: NativeAsk };

export const NATIVE_ASK_HOOK_ENV = 'GUGU_NO_NATIVE_ASK';

/** The tools a `config` or `hook` declaration names for this surface; none for the other forms. */
export function nativeAskTools(descriptor: Declares, surface: HarnessSessionSurface): readonly string[] {
  const control = descriptor.nativeAsk?.[surface];
  return control?.kind === 'config' || control?.kind === 'hook' ? control.tools : [];
}

export function nativeAskLaunch(
  descriptor: Declares,
  surface: HarnessSessionSurface,
): { args: readonly string[]; env: Readonly<Record<string, string>> } {
  const control = descriptor.nativeAsk?.[surface];
  if (control?.kind === 'hook') return { args: [], env: { [NATIVE_ASK_HOOK_ENV]: '1' } };
  return control?.kind === 'launch' ? { args: control.args ?? [], env: control.env ?? {} } : { args: [], env: {} };
}
