import { createContext } from 'react';
import type { LinkPillReference } from '@gugu/session-shared/markdown/dialect';

export type LinkPillKind = 'file' | 'group' | 'topic' | 'message' | 'session' | 'person' | 'agent';
export type DraftLinkName = { name: string; mark: LinkPillKind | null; title?: string };
export type PromptLinkResolver = (link: LinkPillReference, messageChat: string | undefined, signal: AbortSignal) => Promise<DraftLinkName | null>;

/** The signed-in host owns the permission-checked reads. An editor by itself reads no names. */
export const PromptLinkResolverContext = createContext<PromptLinkResolver | null>(null);
