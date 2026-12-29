import type { CustomModelProtocolProbe } from '@gugu/session-core/workspace-server/agent-config'
import { describe, expect, it, vi } from 'vitest'
import { probeModelList } from './ConnectionModelPicker'

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({ getAgentConfigRuntimeClient: vi.fn() }))
vi.mock('./subscription-queries', () => ({ errorText: vi.fn() }))

const endpoint: CustomModelProtocolProbe['endpoints'][number] = {
  protocol: 'openai-responses', baseUrl: 'https://models.example.test',
}

describe('model list answers from protocol probes', () => {
  it('keeps an available list and marks only unanswered protocols as undecided', () => {
    expect(probeModelList({
      endpoints: [endpoint],
      models: ['example-model'],
      failures: [
        { step: 'anthropic-messages', reason: 'unauthorized' },
        { step: 'openai-chat-completions', reason: 'timeout' },
        { step: 'models', reason: 'dns' },
        { step: 'gemini-generate-content', reason: 'model-not-found' },
      ],
    })).toEqual({
      kind: 'listed', models: ['example-model'], windows: {}, endpoints: [endpoint], undecided: ['openai-chat-completions'], unconfirmed: ['openai-chat-completions'],
    })
  })

  it('keeps the address that rejected the key when no model list was found', () => {
    expect(probeModelList({
      endpoints: [], models: [], refused: [endpoint],
      failures: [{ step: 'openai-responses', reason: 'unauthorized' }, { step: 'models', reason: 'no-list' }],
    })).toEqual({ kind: 'unlisted', reason: 'unauthorized', endpoints: [], refused: [endpoint] })
  })

  it('allows manual model entry for a known endpoint and reports a transport failure otherwise', () => {
    const failures: CustomModelProtocolProbe['failures'] = [
      { step: 'openai-responses', reason: 'model-not-found' }, { step: 'models', reason: 'dns' },
    ]
    expect(probeModelList({ endpoints: [], models: [], unserved: [endpoint], failures }))
      .toEqual({ kind: 'unlisted', reason: 'no-list', endpoints: [] })
    expect(probeModelList({ endpoints: [], models: [], failures }))
      .toEqual({ kind: 'unlisted', reason: 'dns', endpoints: [] })
  })
})
