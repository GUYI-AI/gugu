/** The preference is scoped to the harness and the picker ID, including the connection or Gugu prefix. */
export function contextThresholdKey(harness: string, model: string): string {
  return JSON.stringify([harness, model]);
}

export function supportsContextThreshold(harness: string): boolean {
  return harness === 'codex' || harness === 'claude' || harness === 'opencode' || harness === 'pi';
}

/**
 * Where a harness compacts on its own inside a `window`-token context when no threshold is saved: the value the
 * auto-compaction row shows. Codex is absent because its bridge reports its own (`gugu/autoCompact`).
 *
 * - Claude: the row's value is its auto-compact window (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`). code.claude.com/docs/en/model-config
 *   "Default auto-compact thresholds": "Claude Code compacts when the conversation reaches the model's context limit",
 *   except "Current models with a native 1M window compact near 400K tokens by default", and a model ID it does not
 *   recognize (a gateway alias: every Gugu platform model, a connection model not named `claude-*`) compacts at the
 *   window it is told (`CLAUDE_CODE_MAX_CONTEXT_TOKENS`).
 * - OpenCode: opencode.ai/docs/compaction, `compaction.buffer` default "15%", "at least 16k": the room kept free.
 * - Pi: pi-mono packages/coding-agent/docs/compaction.md, `contextTokens > contextWindow - reserveTokens`, `reserveTokens` 16384.
 */
export function defaultAutoCompactTokens(harness: string, model: string, window: number): number | undefined {
  if (harness === 'claude') {
    const id = model.startsWith('platform:') ? undefined : model.startsWith('custom:') ? model.split(':')[2] : model;
    const recognized = id !== undefined && (!model.startsWith('custom:') || id.startsWith('claude-'));
    return recognized ? Math.min(window, CLAUDE_NATIVE_1M_AUTO_COMPACT) : window;
  }
  if (harness === 'opencode') return window - Math.max(Math.round(window * 0.15), 16_000);
  if (harness === 'pi') return window - 16_384;
  return undefined;
}

const CLAUDE_NATIVE_1M_AUTO_COMPACT = 400_000;

export function contextThresholdMinimum(harness: string): number {
  // CLAUDE_CODE_AUTO_COMPACT_WINDOW has a native 100K floor.
  return harness === 'claude' ? 100_000 : 8_000;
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
  maximum: number;
}

/**
 * What a session hands its harness: the saved auto-compaction point if there is one, the bound it was saved under, and
 * the context tier chosen in the composer (`window`), which is the window the model runs with.
 */
export type SessionContextLimit = { tokens?: number; maximum: number; window?: number };

/** A smaller window preserves an existing threshold as far as the new strict bound permits. */
export function contextThresholdForWindow(
  previous: ContextThresholdPreference,
  maximum: number,
): ContextThresholdPreference {
  return { tokens: Math.min(previous.tokens, maximum - 1), maximum };
}

export const CONTEXT_WINDOW_ENV = 'GUGU_MODEL_CONTEXT_WINDOW';

export function contextCompactionSettings(env: Record<string, string | undefined>, currentWindow?: number | null) {
  const tokens = Number(env[CONTEXT_THRESHOLD_ENV]);
  const configuredWindow = Number(env[CONTEXT_WINDOW_ENV]);
  const maximum = currentWindow || configuredWindow;
  const selectedLimit = configuredWindow > 0 ? Math.min(maximum, configuredWindow) : maximum;
  if (!Number.isSafeInteger(tokens) || !Number.isSafeInteger(selectedLimit) || !Number.isSafeInteger(maximum)
    || tokens <= 0 || tokens >= selectedLimit) return undefined;
  return { tokens, reserve: maximum - tokens };
}
