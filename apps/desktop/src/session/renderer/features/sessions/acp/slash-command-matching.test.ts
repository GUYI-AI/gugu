import { describe, expect, it } from 'vitest';

import { advertisedCommandItems, catalogCommandItems, filterSlashCommands, groupSlashItems } from './slash-command-matching';

// gugu-dev#1644: before an agent has a session, the `/` menu offers its harness's commands from the probed catalog, in the
// same shape a running session's commands take (the token the agent receives, the hint of what follows).
describe('catalogCommandItems', () => {
  it('offers a ready catalog\'s commands as a session offers its own', () => {
    expect(catalogCommandItems({ kind: 'ready', models: [], selected: null, efforts: [], selectedEffort: null, commands: [
      { name: 'goal', description: 'Set a goal', input: { hint: '[--tokens N] <goal>' } }, { name: '$skill', description: 'A skill' }] }))
      .toEqual([
        { id: 'goal', name: 'goal', token: '/goal', description: 'Set a goal', behavior: 'insert', inputHint: '[--tokens N] <goal>' },
        { id: '$skill', name: '$skill', token: '$skill', description: 'A skill', behavior: 'insert' },
      ]);
  });

  it('offers them while the harness wants a sign-in too (a person on Gugu\'s models never signs in there)', () => {
    expect(catalogCommandItems({ kind: 'auth-required', authMethods: [], efforts: [], selectedEffort: null, commands: [{ name: 'goal', description: 'Set a goal' }] })
      .map((item) => item.token)).toEqual(['/goal']);
  });

  it('offers nothing for a catalog that is not ready or heard no commands', () => {
    expect(catalogCommandItems({ kind: 'unknown' })).toEqual([]);
    expect(catalogCommandItems({ kind: 'ready', models: [], selected: null, efforts: [], selectedEffort: null })).toEqual([]);
  });
});

describe('advertisedCommandItems', () => {
  it('offers a name advertised twice once, as first advertised (a skill under config/skills and a plugin)', () => {
    const items = advertisedCommandItems([
      { name: 'grill-with-docs', description: 'from config/skills' },
      { name: 'grilling', description: 'Grill' },
      { name: 'grill-with-docs', description: 'from config/plugins/dev/skills' },
    ]);
    expect(items.map((item) => [item.id, item.description])).toEqual([
      ['grill-with-docs', 'from config/skills'],
      ['grilling', 'Grill'],
    ]);
  });
});

it('groups exact advertised skills, scanned references and all prompts with one menu structure', () => {
  const plus = { id: 'manage', name: 'Manage prompts', behavior: 'execute', sectionAction: true } as const;
  const all = groupSlashItems([
    { id: 'file', name: 'My scan', behavior: 'insert', fileReference: { id: '/test/SKILL.md', label: '/test/SKILL.md', kind: 'file' } },
    ...advertisedCommandItems([{ name: '$inspect', description: 'A skill' }, { name: 'skill-in-name', description: 'A command' }]),
  ], [plus, { id: 'app-prompt', name: 'From app', behavior: 'insert', kind: 'prompt', token: 'Contents' }],
  { commands: 'Commands', skills: 'Skills', prompts: 'Prompts' });
  expect(all.map(item => [item.id, item.section])).toEqual([
    ['skill-in-name', 'Commands'], ['file', 'Skills'], ['$inspect', 'Skills'], ['manage', 'Prompts'], ['app-prompt', 'Prompts'],
  ]);
  expect(all[3]).toMatchObject(plus);
  expect(all[4]?.token).toBe('Contents');
});

describe('filterSlashCommands', () => {
  it('finds either spelling of the same title without folding distinct accents or changing the inserted text', () => {
    const prompts = ['Cafe\u0301', 'Café', 'Cafè'].map((name) => ({
      id: name, name, kind: 'prompt' as const, token: 'Write ' + name, behavior: 'insert' as const,
    }));
    for (const query of [' CAFÉ ', 'cafe\u0301']) {
      const matches = filterSlashCommands(prompts, query);
      expect(matches.map((item) => item.token)).toEqual(['Write Cafe\u0301', 'Write Café']);
      expect(matches[0]).toBe(prompts[0]);
    }
  });

  it('ranks equivalent exact names ahead of prefixes, labels and previews, keeping provider order for ties', () => {
    const items = ['notes', 'alias', 'Café-xl', 'Cafe\u0301', 'Café'].map((name) => ({
      id: name, name, behavior: 'insert' as const,
      label: name === 'alias' ? 'Cafe\u0301' : name,
      description: name === 'notes' ? 'About Cafe\u0301' : '',
    }));
    expect(filterSlashCommands(items, 'café').map((item) => item.name)).toEqual(['Cafe\u0301', 'Café', 'Café-xl', 'alias', 'notes']);
    expect(filterSlashCommands(items, '')).toEqual(items);
  });
});
