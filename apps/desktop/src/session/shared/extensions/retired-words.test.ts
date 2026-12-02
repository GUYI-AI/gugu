import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION } from './bridge-protocol';
import { safeParseExtensionManifest } from './manifest';
import { RETIRED_BINDING_ACTIONS, RETIRED_CAPABILITIES, RETIRED_FIELDS } from './retired-words';

// gugu-assistant 1.0.1 as published in gugu-apps: what installed copies of the retired assistant's App declare.
const assistantApp = JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__/gugu-assistant-1.0.1.manifest.json'), 'utf8'));

describe('retired manifest words', () => {
  it('an installed gugu-assistant 1.0.1 still parses, and none of its retired words is declared', () => {
    const parsed = safeParseExtensionManifest(assistantApp);
    if (!parsed.ok) throw new Error(parsed.issues.join('\n'));
    const capabilities = parsed.manifest.permissions?.capabilities ?? [];
    const actions = parsed.manifest.permissions?.bindings?.flatMap((binding) => binding.actions) ?? [];
    expect(assistantApp.permissions.capabilities).toEqual(expect.arrayContaining(['chat:work', 'chat:schedules', 'chat:schedules:control']));
    for (const word of Object.keys(RETIRED_CAPABILITIES)) expect(capabilities).not.toContain(word);
    for (const word of Object.keys(RETIRED_BINDING_ACTIONS)) expect(actions).not.toContain(word);
    // Its retired fields are gone too; what it keeps (its page beside the chat) is still there.
    expect(assistantApp.contributes.assistantRules).toBeDefined();
    expect(parsed.manifest.contributes).not.toHaveProperty('assistantRules');
    expect(parsed.manifest.contributes.conversationSurface).toBeDefined();
    expect(parsed.manifest.contributes.conversationSurface).not.toHaveProperty('header');
    expect(parsed.manifest.contributes.conversationSurface).not.toHaveProperty('composerActions');
    for (const binding of parsed.manifest.permissions?.bindings ?? []) expect(binding).not.toHaveProperty('domains');
  });

  it('a retired field value is dropped only with that value: any other still fails', () => {
    const manifest = (header: string) => ({
      id: 'tasks', name: 'Tasks', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'], entry: 'index.html',
      permissions: { capabilities: ['chat:unread', 'chat:surface'], bindings: [{ name: 'main', kind: 'conversation', actions: ['unread', 'surface'] }] },
      contributes: { tabs: [{ name: 'main', title: 'Tasks' }], conversationSurface: { binding: 'main', placement: 'side-panel', header } },
    });
    expect(safeParseExtensionManifest(manifest('assistant')).ok).toBe(true);
    expect(safeParseExtensionManifest(manifest('nonsense')).ok).toBe(false);
  });

  it('only listed words are dropped: an unknown word still fails the manifest', () => {
    const manifest = (capability: string, action: string) => ({
      id: 'tasks', name: 'Tasks', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'], entry: 'index.html',
      permissions: { capabilities: ['chat:unread', capability], bindings: [{ name: 'main', kind: 'conversation', actions: ['unread', action] }] },
      contributes: { tabs: [{ name: 'main', title: 'Tasks' }] },
    });
    expect(safeParseExtensionManifest(manifest('chat:work', 'work')).ok).toBe(true);
    expect(safeParseExtensionManifest(manifest('chat:nonsense', 'work')).ok).toBe(false);
    expect(safeParseExtensionManifest(manifest('chat:work', 'nonsense')).ok).toBe(false);
  });

  it('says when and why each word and field retired', () => {
    for (const reason of [...Object.values(RETIRED_CAPABILITIES), ...Object.values(RETIRED_BINDING_ACTIONS), ...RETIRED_FIELDS.map((field) => field.reason)]) {
      expect(reason).toMatch(/^\d{4}-\d{2}-\d{2}: \S/);
    }
  });
});
