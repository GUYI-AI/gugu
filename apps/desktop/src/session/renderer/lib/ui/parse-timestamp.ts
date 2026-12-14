export function parseTimestamp(input: string | number | Date): Date | null {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  if (typeof input === 'number') {
    const d = new Date(input);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const raw = String(input).trim().replace(/z$/, 'Z');
  if (!raw) return null;

  const hasZone = raw.includes('Z') || raw.includes('+') || /-\d{2}:?\d{2}$/.test(raw);
  const normalized = hasZone ? raw : raw.replace(' ', 'T') + 'Z';
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}
