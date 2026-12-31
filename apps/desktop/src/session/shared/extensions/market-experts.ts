import { z } from 'zod';
import { marketPath, type MarketIndex } from './market';

/**
 * The market's experts: `experts` in the download site's `index.json`, written by the index repository's sync from
 * `experts/<id>/` (gugu-apps scripts/experts.mjs). The desktop's main (market-catalog.ts) and the phone (phoneMarket.ts)
 * read them here. What an account installs is the version's document, one file holding the whole expert.
 */
const texts = {
  name: z.string().min(1),
  profession: z.string().min(1),
  description: z.string().min(1),
  tags: z.array(z.string()).length(3),
  quickPrompts: z.array(z.string()).length(3),
  summary: z.string().min(1),
};
const localized = z.record(z.string(), z.object(texts));

const marketExpertRow = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  version: z.string(),
  author: z.string().min(1),
  category: z.string(),
  publishedAt: z.string(),
  featured: z.boolean().optional(),
  ...texts,
  localized,
  avatar: marketPath,
  whatsNew: z.string().nullable(),
  skills: z.array(z.object({ name: z.string(), description: z.string() })),
  document: marketPath,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
});
type MarketExpertRow = z.infer<typeof marketExpertRow>;

/** An expert as the market offers it now. `avatarUrl`: its picture's public address. */
export type MarketExpert = Omit<MarketExpertRow, 'avatar' | 'featured' | 'document' | 'sha256' | 'bytes'> & { avatarUrl: string; featured: boolean };

/** Where the rest of a skill's folder is, when it holds more than SKILL.md: a public repository, pinned. */
const skillSource = z.object({
  repo: z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  // Plain folder names only: it becomes a sparse-checkout pattern and a path on this computer.
  path: z.string().regex(/^(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SkillSource = z.infer<typeof skillSource>;

const marketExpertDocument = z.object({
  id: z.string(),
  version: z.string(),
  category: z.string(),
  ...texts,
  localized,
  avatar: marketPath,
  body: z.string().min(1),
  skills: z.array(z.object({ name: z.string(), description: z.string(), body: z.string(), source: skillSource.optional() })),
});
/** The whole expert, as an account installs it. */
export type MarketExpertDocument = Omit<z.infer<typeof marketExpertDocument>, 'avatar'> & { avatarUrl: string };

export function marketExpertsFrom(index: MarketIndex, urlOf: (relativePath: string) => string): { experts: MarketExpert[]; invalid: string[] } {
  const experts: MarketExpert[] = [];
  const invalid: string[] = [];
  for (const row of index.experts ?? []) {
    const parsed = marketExpertRow.safeParse(row);
    if (!parsed.success) {
      invalid.push(`${String((row as { id?: unknown } | null)?.id)}: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')}`);
      continue;
    }
    const { avatar, featured, document: _document, sha256: _sha256, bytes: _bytes, ...expert } = parsed.data;
    experts.push({ ...expert, featured: featured === true, avatarUrl: urlOf(avatar) });
  }
  return { experts, invalid };
}

/** The document of the version the index names now, checked against it. */
export async function readMarketExpert(
  index: MarketIndex,
  id: string,
  read: (relativePath: string, maxBytes: number) => Promise<Uint8Array>,
  urlOf: (relativePath: string) => string,
): Promise<MarketExpertDocument> {
  const row = marketExpertRow.safeParse((index.experts ?? []).find((entry) => (entry as { id?: unknown } | null)?.id === id));
  if (!row.success) throw new Error(`The market has no expert ${id}`);
  const { version, document, bytes, sha256 } = row.data;
  const content = await read(document, bytes);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(content)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== sha256) throw new Error(`The market's expert ${id}@${version} is not the file that was published`);
  const { avatar, ...expert } = marketExpertDocument.parse(JSON.parse(new TextDecoder().decode(content)));
  return { ...expert, avatarUrl: urlOf(avatar) };
}

/** `p_expert` of `identity.install_market_expert`: the version's document, in the names the account's experts use. */
export function marketExpertCopy({ version: _version, id: _id, avatarUrl, localized, ...expert }: MarketExpertDocument) {
  return {
    ...expert, avatar: avatarUrl,
    localized: Object.fromEntries(Object.entries(localized).map(([locale, { quickPrompts, ...texts }]) => [locale, { ...texts, quick_prompts: quickPrompts }])),
  };
}
