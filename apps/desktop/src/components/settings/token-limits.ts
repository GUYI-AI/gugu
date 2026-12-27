import { CONTEXT_TIERS } from '@gugu/session-core/models/context-threshold';
import type { CustomModelEntry } from '@gugu/session-core/models/custom-model';

/** The token limits a custom model's form offers, and how a typed limit is read: one copy for one model and for many. */
export const INPUT_LIMITS = [['128K', 131_072], ['200K', 200_000], ['256K', 262_144], ['400K', 400_000], ['1M', 1_000_000]] as const;
export const OUTPUT_LIMITS = [['16K', 16_384], ['32K', 32_768], ['64K', 65_536], ['128K', 128_000], ['384K', 393_216]] as const;
const CONTEXT_LIMITS = CONTEXT_TIERS.map(value => [formatTokenLimit(value), value] as const);
export type LimitKey = 'contextWindow' | 'maxOutput' | 'maxContext';

/** A token count as people say it (300K, 1M, 8K for 8192); never a raw seven-digit number in the field. */
export function formatTokenLimit(value: number | undefined): string {
  if (value === undefined) return '';
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value % 1_000 === 0) return `${value / 1_000}K`;
  if (value % 1_024 === 0) return `${value / 1_024}K`;
  return String(value);
}

/** A window read from a provider's list, to read and never to parse back: 1048576 is "1M", 1016576 is "1016K". */
export function formatListedWindow(value: number): string {
  if (value % 1_048_576 === 0) return `${value / 1_048_576}M`;
  return value % 1_000 === 0 || value % 1_024 === 0 ? formatTokenLimit(value) : `${Math.floor(value / 1_000)}K`;
}

/** What a typed limit means: digits, optionally with K (thousand) or M (million). Empty is the provider default. */
export function parseTokenLimit(text: string): number | undefined | null {
  if (!text.trim()) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(text.trim());
  const value = match ? Math.round(Number(match[1]) * ({ k: 1_000, m: 1_000_000 }[match[2]!.toLowerCase()] ?? 1)) : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * The max context a model can take: at most its input limit, since a session longer than one request can carry is refused
 * by the provider before it reaches the point it compacts at. No input limit (the provider default) caps nothing.
 */
export const capMaxContext = (value: number | undefined, input: number | undefined) => value && input && value > input ? input : value;

/**
 * Whether a limit field is left for Save. A value lowered then would be saved as the dialog closes, unseen; Save refuses it
 * instead, naming the limit, so a changed value is always one the person has seen.
 */
export const leftForSave = ({ relatedTarget }: { relatedTarget: EventTarget | null }) =>
  relatedTarget instanceof HTMLButtonElement && relatedTarget.type === 'submit';

/** The max-context presets under an input limit: the tiers that fit, and the limit itself as the last one. */
export function contextPresets(input: number | undefined): (readonly [string, number])[] {
  if (!input) return [...CONTEXT_LIMITS];
  return [...CONTEXT_LIMITS.filter(([, value]) => value < input), [formatTokenLimit(input), input] as const];
}

/** 「最大上下文」 of a saved model: the largest length its menu offers (owner 11-27 02:38). */
export const maxContextOf = (entry: Pick<CustomModelEntry, 'contextLengths'> | undefined) => entry?.contextLengths?.length ? Math.max(...entry.contextLengths) : undefined;
