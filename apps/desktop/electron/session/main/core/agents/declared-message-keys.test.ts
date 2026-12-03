import { describe, expect, it } from 'vitest';
import { enUSMessages, zhCNMessages } from '../../../../../src/session/renderer/localization/messages';
import { listPlugins, getPlugin } from './plugin-registry';

// Plugins name keys of the renderer's session catalog instead of writing sentences (they have no catalog). A key
// missing from either language would show up raw or throw at render: every declared key must be in both.
describe('message keys plugins declare are in both catalogs', () => {
  const declared = listPlugins().flatMap((plugin) => {
    const keys: string[] = [];
    const noticeKey = plugin.capabilities.acp.kind === 'supported' ? plugin.capabilities.acp.startup?.noticeKey : undefined;
    if (noticeKey) keys.push(noticeKey);
    for (const requirements of Object.values(plugin.capabilities.sessionBundle.runtimeCompatibility ?? {})) {
      for (const requirement of [requirements].flat()) {
        if (requirement.kind === 'semver-supported-floor' && requirement.unsupportedHintKey) keys.push(requirement.unsupportedHintKey);
      }
    }
    return keys.map((key) => [plugin.metadata.id, key] as const);
  });

  it.each(declared)('%s: %s', (_id, key) => {
    expect(Object.hasOwn(enUSMessages, key)).toBe(true);
    expect(Object.hasOwn(zhCNMessages, key)).toBe(true);
  });

  it('the explanations OpenCode and Claude give are in both catalogs', () => {
    const opencode = getPlugin('opencode').behavior.acp!.explainError!({ name: 'Error', message: 'x', data: { stderrTail: 'Database is not empty and has no session table' } });
    for (const key of [opencode!.key, 'chat.modelExcludedByUserAllowlist']) {
      expect(Object.hasOwn(enUSMessages, key)).toBe(true);
      expect(Object.hasOwn(zhCNMessages, key)).toBe(true);
    }
  });
});
