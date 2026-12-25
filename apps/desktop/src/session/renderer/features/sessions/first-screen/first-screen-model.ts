import type { ResumeProject, ResumeProjectsPage } from '@shared/core/session-history/session-history';
import { FIRST_SCREEN_EXAMPLES, type FirstScreenExample, type PhoneExample } from './examples';

export const FIRST_SCREEN_CARDS = 3;

export type FirstScreenCard = { project: ResumeProject } | { example: FirstScreenExample };

export type PhoneCard = { example: PhoneExample };

export const cardKey = (card: FirstScreenCard | PhoneCard) => ('project' in card ? card.project.directory : card.example.id);

/**
 * The cards to draw, or 'pending' while a first project may still turn up (❌ examples that then change under the
 * person). `page` null: the projects of this computer could not be read, so it offers the examples.
 */
export function firstScreenCards(page: ResumeProjectsPage | null | undefined): FirstScreenCard[] | 'pending' {
  if (page === undefined || (page && page.projects.length === 0 && page.pending > 0)) return 'pending';
  const projects = page?.projects.slice(0, FIRST_SCREEN_CARDS) ?? [];
  return [
    ...projects.map((project) => ({ project })),
    ...FIRST_SCREEN_EXAMPLES.slice(0, FIRST_SCREEN_CARDS - projects.length).map((example) => ({ example })),
  ];
}
