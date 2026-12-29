// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { customModelOptionId, type CustomModelConnection } from '@gugu/session-core/models/custom-model';
import { customComposerOptions } from './custom-model-options';

const repair = vi.hoisted(() => vi.fn());
vi.mock('@renderer/lib/open-shell-settings', () => ({ openCustomModelRouteRepair: repair }));

const translate: Parameters<typeof customComposerOptions>[2] = key => key;
const agent: NonNullable<Parameters<typeof customComposerOptions>[1]> = {
  id: 'claude', name: 'Claude',
  capabilities: { modelProtocols: ['anthropic-messages'], customModel: { convertFrom: ['openai-chat-completions'] } },
};

function connection(overrides: Partial<CustomModelConnection>): CustomModelConnection {
  return {
    id: 'fixture', name: 'Custom provider', credentialRef: 'fixture-ref', keySaved: true, preset: null,
    endpoints: [{ protocol: 'anthropic-messages', baseUrl: 'https://api.example.com/v1' }],
    models: [{ id: 'chat', label: 'Chat' }],
    ...overrides,
  };
}

describe('saved model options in the composer', () => {
  it('numbers providers in saved order and omits unkeyed connections and non-chat models', () => {
    const unkeyed = connection({ id: 'first', keySaved: false });
    const saved = connection({ id: 'second', models: [
      { id: 'chat', label: 'Chat', contextWindow: 32_000, contextLengths: [16_000, 32_000], defaultContextLength: 16_000 },
      { id: 'text-embedding-3-small' },
    ] });
    const options = customComposerOptions([unkeyed, saved], agent, translate);
    const id = customModelOptionId({ connectionId: 'second', modelId: 'chat' });
    expect(Object.keys(options)).toEqual([id]);
    expect(options[id]).toMatchObject({
      name: 'Chat', providerLabel: 'Custom provider 2', tag: 'Custom provider 2',
      modelFeatures: { contextWindowSize: 32_000, contextLengths: [16_000, 32_000], defaultContextLength: 16_000 },
    });
  });

  it('offers a repair for the selected machine using a compatible existing route address', () => {
    const saved = connection({
      endpoints: [{ protocol: 'openai-chat-completions', baseUrl: 'https://api.example.com/v1' }],
      routes: [{
        id: '487f9b5e-15a7-4589-bc35-15282d097111', incoming: 'openai-responses', outgoing: 'openai-chat-completions',
        baseUrl: 'https://api.example.com/compat',
      }],
    });
    const id = customModelOptionId({ connectionId: saved.id, modelId: 'chat' });
    expect(customComposerOptions([saved], agent, translate)[id]).toMatchObject({
      disabled: true, disabledReason: 'customModels.protocolCustom',
    });
    expect(customComposerOptions([saved], agent, translate)[id]?.disabledAction).toBeUndefined();
    const onClose = vi.fn();
    customComposerOptions([saved], agent, translate, 'remote')[id]?.disabledAction?.open(onClose);
    expect(repair).toHaveBeenCalledExactlyOnceWith({
      machine: 'remote', connection: saved, onClose,
      route: {
        incoming: 'anthropic-messages', outgoing: 'openai-chat-completions',
        modelId: 'chat', baseUrl: 'https://api.example.com/compat',
      },
    });
  });

  it('offers no route when neither an address nor a saved route speaks what the engine accepts, and says to change engine', () => {
    const codex: typeof agent = {
      id: 'codex', name: 'Codex',
      capabilities: { modelProtocols: ['openai-responses'], customModel: { convertFrom: ['openai-chat-completions'] } },
    };
    const id = customModelOptionId({ connectionId: 'fixture', modelId: 'chat' });
    for (const [preset, reason] of [[null, 'customModels.protocolCustomSwitch'], ['deepseek', 'customModels.protocolPresetSwitch']] as const) {
      const option = customComposerOptions([connection({ preset })], codex, translate, 'remote')[id];
      expect(option).toMatchObject({ disabled: true, disabledReason: reason });
      expect(option?.disabledAction).toBeUndefined();
    }
  });

  it('says a protocol the engine could use is unconfirmed rather than that the address lacks it', () => {
    const codex: typeof agent = {
      id: 'codex', name: 'Codex',
      capabilities: { modelProtocols: ['openai-responses'], customModel: { convertFrom: ['openai-chat-completions'] } },
    };
    const id = customModelOptionId({ connectionId: 'fixture', modelId: 'chat' });
    const option = customComposerOptions([connection({ unconfirmedProtocols: ['openai-chat-completions'] })], codex, translate, 'remote')[id];
    expect(option).toMatchObject({ disabled: true, disabledReason: 'customModels.protocolUnconfirmed' });
    expect(option?.disabledAction).toBeUndefined();
    // A protocol the engine could not use anyway changes nothing.
    expect(customComposerOptions([connection({ unconfirmedProtocols: ['gemini-generate-content'] })], codex, translate)[id])
      .toMatchObject({ disabledReason: 'customModels.protocolCustomSwitch' });
  });
});
