import { createContext } from 'react';
import type { LinkPillReference } from '@gugu/session-shared/markdown/dialect';

export type PromptLinkResolver = (link: LinkPillReference, messageChat?: string) => Promise<string | null>;

/** The signed-in host owns the permission-checked reads. An editor by itself reads no names. */
export const PromptLinkResolverContext = createContext<PromptLinkResolver | null>(null);
