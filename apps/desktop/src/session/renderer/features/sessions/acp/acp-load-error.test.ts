import { describe, expect, it } from 'vitest';
import { AcpStartError } from '@renderer/lib/acp/acp-live-session';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import { enUSMessages, zhCNMessages } from '@renderer/localization/messages';
import { guguStartFailureText, reasonActions } from '../gugu-reason';
import { initialAuthAction, toLoadError } from './acp-load-error';

function spawnFailed(data: Record<string, string>) {
  return new AcpStartError({
    type: 'spawn_failed',
    cause: { name: 'Error', message: 'opencode acp: version', code: 'runtime-version-unsupported', data },
  } as never);
}

describe('toLoadError — runtime version', () => {
  it('a version below the floor carries both versions', () => {
    const error = toLoadError(spawnFailed({ installedVersion: '1.17.0', supportedFloor: '1.18.0' }));
    expect(error).toEqual({ kind: 'runtime_upgrade', message: expect.any(String), installedVersion: '1.17.0', supportedFloor: '1.18.0' });
  });
});

describe('toLoadError — what the harness says a failure means', () => {
  it('carries the explanation key and parameters off the failure data', () => {
    const error = toLoadError(new AcpStartError({
      type: 'initialize_failed',
      cause: { name: 'Error', message: 'broken pipe', data: { exitCode: 1, explanation: { key: 'chat.opencodeDatabaseFrom2x' } } },
    } as never));
    expect(error).toMatchObject({ kind: 'generic', message: 'broken pipe', explanation: { key: 'chat.opencodeDatabaseFrom2x' } });
  });

  it('a model that cannot be applied keeps its explanation (Claude: the user allowlist excludes it)', () => {
    const error = toLoadError(new AcpStartError({
      type: 'set_config_failed',
      cause: { name: 'Error', message: 'Invalid value', data: { explanation: { key: 'chat.modelExcludedByUserAllowlist', params: { setting: '~/.claude/settings.json availableModels' } } } },
    } as never));
    expect(error).toMatchObject({ kind: 'model_unavailable', explanation: { key: 'chat.modelExcludedByUserAllowlist', params: { setting: '~/.claude/settings.json availableModels' } } });
  });
});

describe('toLoadError — structured harness resolution', () => {
  const error = (message: string, code?: string) => new AcpStartError({
    type: 'spawn_failed', cause: { name: 'Error', message, ...(code ? { code } : {}) },
  } as never);

  it.each([
    ['harness-not-installed', 'harness_not_installed'],
    ['harness-updating', 'harness_updating'],
  ])('keeps %s when the diagnostic is translated or reworded', (code, kind) => {
    const message = '启动器暂时不可用';
    expect(toLoadError(error(message, code))).toEqual({ kind, message });
  });

  it.each(['terminal not installed: an unrelated shell command failed', 'tool is updating: that was incidental'])(
    'does not infer a repair from an unstructured diagnostic (%s)', message => {
      expect(toLoadError(error(message))).toEqual({ kind: 'generic', message });
    },
  );
});

it.each([
  ['key-missing', 'chat.recoveryOpenModelSettings'],
  ['key-rejected', 'chat.openModelSettings'],
] as const)('uses the existing model settings copy for %s', (reason, messageKey) => {
  const openModelSettings = () => {};
  for (const messages of [enUSMessages, zhCNMessages]) {
    const actions = reasonActions(reason, { openModelSettings }, (key) => messages[key]);
    expect(actions).toEqual([{ kind: 'model-settings', label: messages[messageKey], run: openModelSettings }]);
  }
});

it('says whose key cannot be read, and offers the settings and another try', () => {
  const message = 'This computer cannot read the saved model key. (gugu-models:key-unreadable)';
  const openModelSettings = () => {}, retry = () => {};
  for (const messages of [enUSMessages, zhCNMessages]) {
    const say = (key: keyof typeof messages, values?: Record<string, string>) => messages[key].replace('{device}', values?.device ?? '');
    expect(guguStartFailureText(message, say)).toBe(messages['guguCatalog.reason.key-unreadable']);
    expect(guguStartFailureText(message, say, 'Study PC')).toContain('Study PC');
    expect(guguStartFailureText(message, say, 'Study PC', true)).toBe(messages['guguCatalog.reason.key-unreadable-offline'].replace('{device}', 'Study PC'));
    expect(reasonActions('key-unreadable', { openModelSettings, retry }, say).map(({ label, run }) => [label, run]))
      .toEqual([[messages['chat.openModelSettings'], openModelSettings], [messages['sessionError.sessionStartRetry'], retry]]);
  }
});

describe('initial ACP authentication — Q395 signed-out receipts', () => {
  it('labels auth recovery as opening model settings without changing the key-edit action', () => {
    expect(enUSMessages['chat.recoveryOpenModelSettings']).toBe('Open model settings');
    expect(zhCNMessages['chat.recoveryOpenModelSettings']).toBe('打开模型设置');
    expect(enUSMessages['chat.openModelSettings']).toBe('Change key in Settings');
    expect(zhCNMessages['chat.openModelSettings']).toBe('去设置改 Key');
  });

  it.each([
    ['qwen', 'Authentication required: Use /auth to sign in or configure a model first.'],
    ['pi', 'Authentication required: Configure an API key or log in with an OAuth provider.'],
  ])('%s uses the existing model-settings route without a preview flag', (providerId, message) => {
    const rpc = { name: 'ProviderError', code: -32000, message };
    const failure = toLoadError(new AcpStartError({ type: 'auth_required', cause: rpc }));
    // An undeclared auth method supplies no runnable button to the panel.
    expect(pluginRegistry.get(providerId)?.capabilities.auth).toEqual({ kind: 'none' });

    expect(failure).toEqual({ kind: 'auth_required', message });
    expect(initialAuthAction(failure, providerId, false)).toBe('model-settings');
  });

  it.each([
    ['its sign-in was removed', { code: -32000, message: 'Authentication required: run codex login', data: { signIn: 'gone' } }, 'gone'],
    ['its sign-in was refused', { code: -32603, message: 'workspace routing discovery unauthorized (401)' }, 'expired'],
    ['another client took its sign-in over', { code: -32603, message: 'Codex refresh token was revoked' }, 'revoked'],
    ['nobody has signed in', { code: -32000, message: 'Authentication required: sign in to Codex' }, undefined],
  ])('tells why Codex needs a sign-in: %s', (_why, cause, signInReason) => {
    expect(toLoadError(new AcpStartError({ type: 'auth_required', cause: { name: 'ProviderError', ...cause } })))
      .toEqual({ kind: 'auth_required', message: cause.message, ...(signInReason ? { signInReason } : {}) });
  });

  it('keeps a real sign-in action and does not reinterpret revoked or unrelated failures', () => {
    const good = { kind: 'auth_required', message: 'Authentication required' } as const;
    const revoked = { ...good, signInReason: 'revoked' } as const;
    expect(initialAuthAction(good, 'claude', true)).toBe('sign-in');
    expect(initialAuthAction(good, 'pi', true)).toBe('sign-in');
    expect(initialAuthAction(revoked, 'pi', false)).toBeNull();
    expect(initialAuthAction(revoked, 'codex', true)).toBe('sign-in');
    expect(initialAuthAction(good, 'dsh', false)).toBeNull();
    expect(initialAuthAction(good, undefined, false)).toBeNull();
    expect(initialAuthAction({ kind: 'generic', message: '-32603' }, 'pi', false)).toBeNull();
  });
});

describe('toLoadError — a journal out of reach', () => {
  it('says the link and the machine it is on, and the words a person reads, in both languages', () => {
    const error = Object.assign(new Error('/data/session-journal'), { code: 'journal_unreachable' });
    expect(toLoadError(error)).toEqual({ kind: 'journal_unreachable', message: '/data/session-journal', link: '/data/session-journal', deviceId: null });
    expect(toLoadError(error, 'machine-2')).toMatchObject({ kind: 'journal_unreachable', deviceId: 'machine-2' });
    for (const messages of [enUSMessages, zhCNMessages]) {
      expect(messages['transcript.condition.journalUnreachable']).toContain('{link}');
      expect(messages['transcript.condition.journalUnreachableOn']).toContain('{link}');
      expect(messages['transcript.condition.journalUnreachableOn']).toContain('{device}');
    }
    expect(zhCNMessages['transcript.condition.journalUnreachable']).toBe('会话记录在 {link}，它指向的磁盘没接上。接上后点重试。');
  });
});
