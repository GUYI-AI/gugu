function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * OpenCode ACP translate.rs response(): input excludes cache, output excludes reasoning.
 * Only accept that layout when the provider's total reconciles. Optional zeroes are omitted.
 */
export function opencodePromptUsage(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { inputTokens: input, outputTokens, thoughtTokens = 0, cachedReadTokens: read = 0,
    cachedWriteTokens: write = 0, totalTokens } = value as Record<string, unknown>;
  if (!counter(input) || !counter(outputTokens) || !counter(thoughtTokens) || !counter(read)
    || !counter(write) || !counter(totalTokens) || totalTokens === 0) return null;
  const output = outputTokens + thoughtTokens;
  return input + output + read + write === totalTokens ? { input, output, read, write } : null;
}
