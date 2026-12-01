import { CONTEXT_TIERS } from '@gugu/session-core/models/context-threshold';
import type { CustomModelEntry } from '@gugu/session-core/models/custom-model';

/** The token limits a custom model's form offers, and how a typed limit is read: one copy for one model and for many. */
export const INPUT_LIMITS = [['32K', 32_768], ['64K', 65_536], ['128K', 131_072], ['256K', 262_144]] as const;
export const OUTPUT_LIMITS = [['8K', 8_192], ['16K', 16_384], ['32K', 32_768], ['64K', 65_536]] as const;
export const CONTEXT_LIMITS = CONTEXT_TIERS.map(value => [formatTokenLimit(value), value] as const);
export type LimitKey = 'contextWindow' | 'maxOutput' | 'maxContext';

/** A token count as people say it (300K, 1M, 8K for 8192); never a raw seven-digit number in the field. */
export function formatTokenLimit(value: number | undefined): string {
  if (value === undefined) return '';
  if (value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value % 1_000 === 0) return `${value / 1_000}K`;
  if (value % 1_024 === 0) return `${value / 1_024}K`;
  return String(value);
}

/** What a typed limit means: digits, optionally with K (thousand) or M (million). Empty is the provider default. */
export function parseTokenLimit(text: string): number | undefined | null {
  if (!text.trim()) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(text.trim());
  const value = match ? Math.round(Number(match[1]) * ({ k: 1_000, m: 1_000_000 }[match[2]!.toLowerCase()] ?? 1)) : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** 「最大上下文」 of a saved model: the largest length its menu offers (owner 11-27 02:38). */
export const maxContextOf = (entry: Pick<CustomModelEntry, 'contextLengths'> | undefined) => entry?.contextLengths?.length ? Math.max(...entry.contextLengths) : undefined;
