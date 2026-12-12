import { buildSessionPermissionOptions } from '@shared/session-permission-options';
import { afterEach, describe, expect, it } from 'vitest';
import { i18n } from '@/i18n';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { localizePermissionModeOptions } from './permission-mode-options';
const codexPermissionModes = { 'read-only': { id: ':read-only' }, edit: { id: ':workspace' } };

// Exercise the production translator, not a stub that merely echoes message keys.
describe('permission description interpolation', () => {
  afterEach(async () => { await i18n.changeLanguage('zh-CN'); });

  it.each(['zh-CN', 'en-US'] as const)('names the agent in live and detached %s options', async locale => {
    await i18n.changeLanguage(locale);
    const options = { ':read-only': { name: 'read-only' }, ':workspace': { name: 'workspace' } };
    for (const agentName of ['Codex', 'Named Agent']) {
      const group = buildSessionPermissionOptions({ modeMap: codexPermissionModes })!;
      const canonical = Object.fromEntries(group.available.map(({ id, ...choice }) => [id, choice]));
      for (const reported of [options, canonical]) {
        const shown = localizePermissionModeOptions(reported, translateSessionMessage, agentName, codexPermissionModes);
        expect(shown?.[':read-only'].description).toContain(agentName);
        expect(shown?.[':read-only'].description).not.toMatch(/\{[^}]+\}/);
      }
    }
  });

  it('marks Full Access by its tier, whatever the agent calls the mode', () => {
    const modeMap = { edit: { id: 'default' }, 'full-access': { id: 'auto' } };
    const shown = localizePermissionModeOptions({ default: { name: 'default' }, auto: { name: 'auto' } }, translateSessionMessage, 'Kimi', modeMap);
    expect(shown?.auto.destructive).toBe(true);
    expect(shown?.default.destructive).toBe(false);
  });

  // The host names a reason or a label by message key (a disabled tier, Grok's single full-access row): never shown raw.
  it.each(['zh-CN', 'en-US'] as const)('translates every host-sent key in %s', async locale => {
    await i18n.changeLanguage(locale);
    const gated = buildSessionPermissionOptions({ modeMap: codexPermissionModes, native: [{ id: ':read-only', name: 'Read only' }] })!;
    const grok = buildSessionPermissionOptions({ structuralFullAccess: true })!;
    for (const [group, modeMap] of [[gated, codexPermissionModes], [grok, undefined]] as const) {
      const reported = Object.fromEntries(group.available.map(({ id, ...choice }) => [id, choice]));
      const shown = localizePermissionModeOptions(reported, translateSessionMessage, 'Agent', modeMap);
      for (const option of Object.values(shown ?? {})) {
        expect(option.name).not.toMatch(/^[a-zA-Z]+\.[a-zA-Z]+/);
        expect(option.description ?? '').not.toMatch(/^[a-zA-Z]+\.[a-zA-Z]+/);
      }
    }
    // A harness's own mode name is not a key and passes through untouched.
    expect(localizePermissionModeOptions({ yolo: { name: 'Default' } }, translateSessionMessage, 'Agent')?.yolo.name).toBe('Default');
  });
});
