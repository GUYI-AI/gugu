export function coerceRawSvgContent(payload: unknown): string | undefined {
  if (typeof payload === 'string') {
    return payload;
  }

  if (
    payload &&
    typeof payload === 'object' &&
    'default' in payload &&
    typeof payload.default === 'string'
  ) {
    return payload.default;
  }

  return undefined;
}
