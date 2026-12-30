import { describe, expect, it } from 'vitest';
import type { MachineChoice } from '@renderer/features/remote-hosts/machine-choice';
import type { HistoryEntry, HistorySection } from './history-sections';
import type { BulkStatus } from './history-selection';
import {
  activeCursor,
  baseName,
  countHiddenBySection,
  countSectionLabels,
  directoryPageStatus,
  findIdHit,
  indexingProgress,
  reachableMachines,
  sectionsSpanMachines,
  sessionCount,
} from './session-history-derive';

type DirectoryState = Parameters<typeof directoryPageStatus>[0][number];

function entry(key: string, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return { key, machine: 'local', status: 'active', title: key, providerSessionId: null, offline: false, opens: true, ...overrides } as HistoryEntry;
}

function section(key: string, overrides: Partial<HistorySection> = {}): HistorySection {
  return {
    key,
    label: key,
    path: null,
    machine: null,
    onlineCount: 0,
    statusCounts: { active: 0, archived: 0, 'not-imported': 0 },
    providers: [],
    members: [],
    preview: [],
    offline: [],
    offlineMachines: [],
    ...overrides,
  };
}

function choice(id: string, overrides: Partial<MachineChoice> = {}): MachineChoice {
  return { id, label: id, isLocal: false, isOnline: true, ...overrides };
}

function state(overrides: Partial<DirectoryState> = {}): DirectoryState {
  return { page: null, isLoading: false, isIndexing: false, progress: null, isPrevious: false, error: null, cause: null, ...overrides };
}

// A directory page with `rows` rows out of `matched`: only the counts are read.
function page(rows: number, matched: number): DirectoryState['page'] {
  return { rows: Array.from({ length: rows }, () => ({})), matched } as unknown as DirectoryState['page'];
}

function hidden(...rows: Array<[key: string, sectionKey: string, status: BulkStatus]>) {
  return { hidden: new Map(rows.map(([key, sectionKey, status]): [string, { sectionKey: string; status: BulkStatus }] => [key, { sectionKey, status }])) };
}

describe('baseName', () => {
  it('takes the last segment across either separator, ignoring a trailing one', () => {
    expect(baseName('/srv/work/gugu')).toBe('gugu');
    expect(baseName('C:\\Users\\me\\proj')).toBe('proj');
    expect(baseName('a\\b/c')).toBe('c');
    expect(baseName('/srv/work/')).toBe('work');
    expect(baseName('plain')).toBe('plain');
  });

  it('gives the path back when it has no segment at all', () => {
    expect(baseName('')).toBe('');
    expect(baseName('/')).toBe('/');
    expect(baseName('\\\\')).toBe('\\\\');
  });
});

describe('reachableMachines', () => {
  it('asks only the machines in view that are found, online and awake; the rest read their digest, order kept', () => {
    const choices = [
      choice('local', { isLocal: true }),
      choice('gpu'),
      choice('off', { isOnline: false }),
      choice('cloud', { cloudComputer: 'asleep' }),
      choice('mac'),
    ];
    expect(reachableMachines(choices, choices)).toEqual({ reachable: ['local', 'gpu', 'mac'], unreachable: ['off', 'cloud'] });
  });

  it('a machine in view that is no longer among the choices is unreachable', () => {
    expect(reachableMachines([choice('gone'), choice('gpu')], [choice('gpu')])).toEqual({ reachable: ['gpu'], unreachable: ['gone'] });
  });

  it('judges a machine by its entry in the choices, not by the one in view', () => {
    expect(reachableMachines([choice('gpu')], [choice('gpu', { isOnline: false })])).toEqual({ reachable: [], unreachable: ['gpu'] });
  });

  it('nothing in view → nothing either way', () => {
    expect(reachableMachines([], [choice('gpu')])).toEqual({ reachable: [], unreachable: [] });
  });
});

describe('sectionsSpanMachines', () => {
  it('is false with no sections or with every row on one machine', () => {
    expect(sectionsSpanMachines([])).toBe(false);
    expect(sectionsSpanMachines([section('a', { members: [{ machine: 'gpu', directory: '/x' }, { machine: 'gpu', directory: '/y' }] })])).toBe(false);
    expect(
      sectionsSpanMachines([
        section('a', { members: [{ machine: 'gpu', directory: null }] }),
        section('b', { offlineMachines: ['gpu'] }),
      ])
    ).toBe(false);
  });

  it('is true once two machines appear, online members and offline machines alike, across sections', () => {
    expect(sectionsSpanMachines([section('a', { members: [{ machine: 'gpu', directory: null }, { machine: 'mac', directory: null }] })])).toBe(true);
    expect(sectionsSpanMachines([section('a', { members: [{ machine: 'gpu', directory: null }], offlineMachines: ['wen'] })])).toBe(true);
    expect(
      sectionsSpanMachines([section('a', { members: [{ machine: 'gpu', directory: null }] }), section('b', { members: [{ machine: 'mac', directory: null }] })])
    ).toBe(true);
  });
});

describe('findIdHit', () => {
  const fresh = new Set<string>();
  const target = entry('t', { providerSessionId: 'AbCdEf-1234' });
  const sections = [section('s1', { preview: [entry('x')] }), section('s2', { preview: [target] })];

  it('no query, or only spaces → no hit', () => {
    expect(findIdHit(sections, '', fresh)).toEqual({ idHit: null, idHitSection: null });
    expect(findIdHit(sections, '        ', fresh)).toEqual({ idHit: null, idHitSection: null });
  });

  it('a prefix of six characters or more hits, case-insensitively and trimmed', () => {
    expect(findIdHit(sections, 'abcdef', fresh)).toEqual({ idHit: target, idHitSection: 's2' });
    expect(findIdHit(sections, '  ABCDEF-12  ', fresh)).toEqual({ idHit: target, idHitSection: 's2' });
  });

  it('shorter than six, with a space inside, or not a prefix → no hit', () => {
    expect(findIdHit(sections, 'abcde', fresh).idHit).toBeNull();
    expect(findIdHit(sections, 'abc def', fresh).idHit).toBeNull();
    expect(findIdHit(sections, 'abcdef\t12', fresh).idHit).toBeNull();
    expect(findIdHit(sections, 'bcdef-1', fresh).idHit).toBeNull();
  });

  it('matches the gugu session id as well as the provider session id', () => {
    const gugu = entry('g', { gugu: { projectId: 'p', sessionId: 'conv-998877', runtime: 'acp' } as HistoryEntry['gugu'] });
    expect(findIdHit([section('s', { preview: [gugu] })], 'conv-99', fresh)).toEqual({ idHit: gugu, idHitSection: 's' });
  });

  it('finds offline rows too and names their section', () => {
    const offline = entry('o', { providerSessionId: 'offline-session', offline: true });
    expect(findIdHit([section('s1'), section('s2', { offline: [offline] })], 'offline-', fresh)).toEqual({ idHit: offline, idHitSection: 's2' });
  });

  it('a row of a machine still showing the previous page is not found', () => {
    expect(findIdHit(sections, 'abcdef', new Set([target.machine]))).toEqual({ idHit: null, idHitSection: null });
  });

  it('first hit wins in drawn order: a section’s preview, then its offline rows, then the next section', () => {
    const a = entry('a', { providerSessionId: 'same-prefix-a' });
    const b = entry('b', { providerSessionId: 'same-prefix-b', offline: true });
    const c = entry('c', { providerSessionId: 'same-prefix-c' });
    const drawn = [section('s1', { offline: [b] }), section('s2', { preview: [c] })];
    expect(findIdHit(drawn, 'same-prefix', fresh)).toEqual({ idHit: b, idHitSection: 's1' });
    expect(findIdHit([section('s1', { preview: [a], offline: [b] })], 'same-prefix', fresh).idHit).toBe(a);
  });
});

describe('sessionCount', () => {
  it('online count plus the offline rows', () => {
    expect(sessionCount(section('s'))).toBe(0);
    expect(sessionCount(section('s', { onlineCount: 3, offline: [entry('a'), entry('b')] }))).toBe(5);
  });
});

describe('countHiddenBySection', () => {
  it('nothing hidden → empty', () => {
    expect(countHiddenBySection(hidden()).size).toBe(0);
  });

  it('counts active and archived per section, sections in first-seen order', () => {
    const counts = countHiddenBySection(hidden(['a', 's2', 'archived'], ['b', 's1', 'active'], ['c', 's2', 'archived'], ['d', 's2', 'active']));
    expect([...counts.entries()]).toEqual([
      ['s2', { active: 1, archived: 2 }],
      ['s1', { active: 1, archived: 0 }],
    ]);
  });
});

describe('directoryPageStatus', () => {
  it('no machines → not loading, nothing loaded, no more', () => {
    expect(directoryPageStatus([])).toEqual({ isLoading: false, isIndexing: false, loaded: 0, hasMore: false });
  });

  it('a missing state or one still loading counts as loading', () => {
    expect(directoryPageStatus([undefined as unknown as DirectoryState])).toEqual({ isLoading: true, isIndexing: false, loaded: 0, hasMore: false });
    expect(directoryPageStatus([state(), state({ isLoading: true })]).isLoading).toBe(true);
  });

  it('indexing if any machine is', () => {
    expect(directoryPageStatus([state(), state({ isIndexing: true })]).isIndexing).toBe(true);
    expect(directoryPageStatus([state(), state()]).isIndexing).toBe(false);
  });

  it('loaded is the longest page; more while any page has fewer rows than matched', () => {
    expect(directoryPageStatus([state({ page: page(3, 10) }), state({ page: page(7, 7) }), state()])).toMatchObject({ loaded: 7, hasMore: true });
    expect(directoryPageStatus([state({ page: page(3, 3) }), state({ page: page(7, 7) })])).toMatchObject({ loaded: 7, hasMore: false });
    expect(directoryPageStatus([state({ page: page(0, 0) })])).toMatchObject({ loaded: 0, hasMore: false });
  });
});

describe('activeCursor', () => {
  const rows = [entry('a'), entry('b'), entry('c')];

  it('no rows and nothing picked → no cursor', () => {
    expect(activeCursor([], null, null)).toEqual({ active: null, activeIndex: -1, highlightedKey: null });
  });

  it('the row the user picked wins, even over an id hit, and is the highlighted one', () => {
    expect(activeCursor(rows, 'b', rows[2])).toEqual({ active: rows[1], activeIndex: 1, highlightedKey: 'b' });
  });

  it('a picked row no longer in the list falls back to the id hit, highlighted', () => {
    expect(activeCursor(rows, 'gone', rows[2])).toEqual({ active: rows[2], activeIndex: 2, highlightedKey: 'c' });
  });

  it('no pick and no id hit → the first row, nothing highlighted', () => {
    expect(activeCursor(rows, null, null)).toEqual({ active: rows[0], activeIndex: 0, highlightedKey: null });
    expect(activeCursor(rows, 'gone', null)).toEqual({ active: rows[0], activeIndex: 0, highlightedKey: null });
  });

  it('an id hit that is not among the rows is not followed', () => {
    const elsewhere = entry('z');
    expect(activeCursor(rows, null, elsewhere)).toEqual({ active: rows[0], activeIndex: 0, highlightedKey: null });
    expect(activeCursor([], null, elsewhere)).toEqual({ active: null, activeIndex: -1, highlightedKey: null });
  });
});

describe('countSectionLabels', () => {
  it('counts labels of sections that have a path; project sections (no path) and an empty path are left out', () => {
    const counts = countSectionLabels([
      section('dir:gpu:/a/task-home', { label: 'task-home', path: '/a/task-home' }),
      section('dir:mac:/b/task-home', { label: 'task-home', path: '/b/task-home' }),
      section('dir:gpu:/c/web', { label: 'web', path: '/c/web' }),
      section('project:x', { label: 'task-home' }),
      section('dir:gpu:', { label: 'empty', path: '' }),
    ]);
    expect([...counts.entries()]).toEqual([
      ['task-home', 2],
      ['web', 1],
    ]);
  });

  it('no sections → empty', () => {
    expect(countSectionLabels([]).size).toBe(0);
  });
});

describe('indexingProgress', () => {
  it('nobody indexing → no indexing states and an empty (not null) progress list', () => {
    expect(indexingProgress([state(), state()])).toEqual({ indexing: [], progress: [] });
  });

  it('only the indexing machines count; their progress in order when every one has some', () => {
    const one = state({ isIndexing: true, progress: { indexed: 1, discovered: 4 } });
    const two = state({ isIndexing: true, progress: { indexed: 5, discovered: 5 } });
    expect(indexingProgress([one, state(), two, undefined as unknown as DirectoryState])).toEqual({
      indexing: [one, two],
      progress: [{ indexed: 1, discovered: 4 }, { indexed: 5, discovered: 5 }],
    });
  });

  it('one indexing machine without progress yet (only read its cache) → no progress at all', () => {
    const cached = state({ isIndexing: true });
    const scanned = state({ isIndexing: true, progress: { indexed: 2, discovered: 9 } });
    expect(indexingProgress([scanned, cached])).toEqual({ indexing: [scanned, cached], progress: null });
  });
});
