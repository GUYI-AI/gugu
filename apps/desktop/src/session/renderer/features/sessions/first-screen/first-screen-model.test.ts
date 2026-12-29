import { describe, expect, it, vi } from 'vitest';
import type { ResumeProject } from '@shared/core/session-history/session-history';
import { cardKey, firstScreenCards } from './first-screen-model';

vi.mock('./examples', () => ({ FIRST_SCREEN_EXAMPLES: [{ id: 'sales' }, { id: 'homepage' }, { id: 'vacuums' }] }));

const project = (directory: string) => ({ directory }) as ResumeProject;
const keys = (cards: ReturnType<typeof firstScreenCards>) => (cards === 'pending' ? cards : cards.map(cardKey));

describe('firstScreenCards', () => {
  it('fills three with examples after the projects', () => {
    expect(keys(firstScreenCards({ projects: [project('/w/site')], pending: 0 }))).toEqual(['/w/site', 'sales', 'homepage']);
    expect(keys(firstScreenCards({ projects: [], pending: 0 }))).toEqual(['sales', 'homepage', 'vacuums']);
    expect(keys(firstScreenCards({ projects: ['a', 'b', 'c', 'd'].map(project), pending: 0 }))).toEqual(['a', 'b', 'c']);
  });

  it('draws nothing while the first project may still turn up', () => {
    expect(firstScreenCards(undefined)).toBe('pending');
    expect(firstScreenCards({ projects: [], pending: 4 })).toBe('pending');
    expect(keys(firstScreenCards({ projects: [project('a')], pending: 4 }))).toEqual(['a', 'sales', 'homepage']);
  });

  it('offers the examples when the projects cannot be read', () => {
    expect(keys(firstScreenCards(null))).toEqual(['sales', 'homepage', 'vacuums']);
  });
});
