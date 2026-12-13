// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { invokeOnMachine } from '@renderer/lib/ipc'
import { fetchPlatformModelCatalog } from '@renderer/features/sessions/session-config/platform-model-catalog'

vi.mock('@renderer/lib/ipc', async original => ({
  ...await original<typeof import('@renderer/lib/ipc')>(),
  invokeOnMachine: vi.fn(),
}))

it.each([
  { name: 'an old reply without the selection field', reply: {}, expected: undefined },
  { name: 'an explicit cleared selection', reply: { sessionSelection: null }, expected: null },
  { name: 'a selection with a blank ID', reply: { sessionSelection: { modelId: '  ' } }, expected: undefined },
  { name: 'a model ID with surrounding whitespace', reply: { sessionSelection: { modelId: ' example/chosen ' } }, expected: { modelId: 'example/chosen' } },
])('preserves $name from the host', async ({ reply, expected }) => {
  vi.mocked(invokeOnMachine).mockResolvedValueOnce({
    ...reply,
    agentDefault: { modelId: ' example/default ' },
    models: [null, { id: 'example/bad', protocol: 'unknown' }],
  })
  await expect(fetchPlatformModelCatalog('codex', 'acp', 'session-id', 'host')).resolves.toEqual({
    models: [],
    agentDefault: { modelId: 'example/default' },
    sessionSelection: expected,
    catalogError: null,
  })
})
