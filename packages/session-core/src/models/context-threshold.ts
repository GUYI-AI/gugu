/** The preference is scoped to the harness and the picker ID, including the connection or Gugu prefix. */
export function contextThresholdKey(harness: string, model: string): string {
  return JSON.stringify([harness, model]);
}

export function supportsContextThreshold(harness: string): boolean {
  return ['codex', 'claude', 'opencode', 'pi', 'kilocode', 'mimocode', 'hermes', 'qwen', 'codebuddy', 'antigravity'].includes(harness);
}

/** A selected window is independent of a saved threshold and belongs to this session. */
export function supportsContextWindow(harness: string, model: string): boolean {
  if (['codex', 'mimocode', 'hermes', 'qwen', 'codebuddy'].includes(harness)) return true;
  return (model.startsWith('platform:') || model.startsWith('custom:'))
    && ['claude', 'opencode', 'pi', 'kilocode', 'dsh'].includes(harness);
}

export function supportsAbsoluteContextThreshold(harness: string): boolean {
  return ['codex', 'claude', 'hermes', 'antigravity'].includes(harness);
}

export function contextThresholdMinimum(harness: string): number {
  // CLAUDE_CODE_AUTO_COMPACT_WINDOW has a native 100K floor.
  return harness === 'claude' ? 100_000 : 8_000;
}

const CODEBUDDY_MIN_WINDOW_TOKENS = 32_000;
const HERMES_MIN_WINDOW_TOKENS = 64_000;
const DSH_MIN_WINDOW_TOKENS = 110_020;

export function contextWindowMinimum(harness: string): number {
  if (harness === 'codebuddy') return CODEBUDDY_MIN_WINDOW_TOKENS;
  if (harness === 'hermes') return HERMES_MIN_WINDOW_TOKENS;
  // DeepSeek requires a pressure budget above its 16% retained tail after 32K output and 65,536 headroom.
  if (harness === 'dsh') return DSH_MIN_WINDOW_TOKENS;
  return contextThresholdMinimum(harness) + 1;
}

/** The context lengths a model menu offers below a model's maximum (owner 11-27 02:38). */
export const CONTEXT_TIERS = [300_000, 600_000, 900_000] as const;
export const DEFAULT_CONTEXT_TIER = CONTEXT_TIERS[0];

/**
 * What one "max context" stands for: every tier that fits under it plus the maximum itself, and 300K by default (the
 * maximum when it is smaller). Stored as the existing `contextLengths` / `defaultContextLength` pair.
 */
export function contextTierChoice(maximum: number): { contextLengths: number[]; defaultContextLength: number } {
  const contextLengths = [...new Set([...CONTEXT_TIERS.filter(value => value <= maximum), maximum])];
  return { contextLengths, defaultContextLength: Math.min(DEFAULT_CONTEXT_TIER, maximum) };
}

export function modelContextLengths(lengths: unknown, defaultLength: unknown, maximum?: number | null) {
  if (!Array.isArray(lengths) || !lengths.length || typeof defaultLength !== 'number' || !lengths.includes(defaultLength)) return null;
  if (lengths.some((value: number) => !Number.isSafeInteger(value) || value <= 0 || (maximum != null && value > maximum))) return null;
  return { contextLengths: [...new Set(lengths as number[])], defaultContextLength: defaultLength };
}

export const CONTEXT_THRESHOLD_ENV = 'GUGU_MODEL_CONTEXT_THRESHOLD';

export interface ContextThresholdPreference {
  tokens: number;
  maximum?: number;
}

/**
 * What a session hands its harness: the saved auto-compaction point if there is one, the bound it was saved under, and
 * the context tier chosen in the composer (`window`), which is the window the model runs with.
 */
export type SessionContextLimit = { tokens?: number; maximum?: number; window?: number };

/** A smaller window preserves an existing threshold as far as the new strict bound permits. */
export function contextThresholdForWindow(
  previous: ContextThresholdPreference,
  maximum: number,
): ContextThresholdPreference {
  return { tokens: Math.min(previous.tokens, maximum - 1), maximum };
}

export const CONTEXT_WINDOW_ENV = 'GUGU_MODEL_CONTEXT_WINDOW';
export const CONTEXT_WINDOW_OVERRIDE_ENV = 'GUGU_MODEL_CONTEXT_WINDOW_OVERRIDE';

export function contextWindowOverride(env: Record<string, string | undefined>, currentWindow?: number | null): number | undefined {
  const value = Number(env[CONTEXT_WINDOW_OVERRIDE_ENV]);
  if (!Number.isSafeInteger(value) || value <= 0) return undefined;
  return currentWindow && currentWindow > 0 ? Math.min(value, currentWindow) : value;
}

export function contextThresholdTokens(env: Record<string, string | undefined>, currentWindow?: number | null): number | undefined {
  const tokens = Number(env[CONTEXT_THRESHOLD_ENV]);
  if (!Number.isSafeInteger(tokens) || tokens <= 0) return undefined;
  const configuredWindow = Number(env[CONTEXT_WINDOW_ENV]);
  const bound = Math.min(currentWindow || Infinity, configuredWindow || Infinity);
  return tokens < bound ? tokens : undefined;
}

export function contextCompactionSettings(env: Record<string, string | undefined>, currentWindow?: number | null) {
  const configuredWindow = Number(env[CONTEXT_WINDOW_ENV]);
  const maximum = currentWindow || configuredWindow;
  const tokens = contextThresholdTokens(env, currentWindow);
  if (tokens === undefined || !Number.isSafeInteger(maximum)) return undefined;
  return { tokens, reserve: maximum - tokens };
}
