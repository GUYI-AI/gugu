/** Usage is split into Gugu models and the person’s own; a session’s own choice means what the region says it means. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readSourceSpansByProviderSession } from '../../../../apps/desktop/electron/session/main/core/usage/model-source-recorder'

const io = vi.hoisted(() => ({ china: false, choice: '' }))

vi.mock('@gugu/core/region', async () => {
  const overseas = await import('../../../../packages/core/src/region-global')
  const china = await import('../../../../packages/core/src/region-cn')
  return { ...overseas, get modelRoute() { return io.china ? china.modelRoute : overseas.modelRoute } }
})
vi.mock('@main/db/client', () => ({
  db: {
    select: (columns: Record<string, unknown>) => {
      const rows = 'providerSessionId' in columns ? [{ id: 'session', providerSessionId: 'provider' }]
        : 'key' in columns ? [{ key: 'sessionpage-platform-model:session', value: io.choice }] : []
      const query = { from: () => query, where: () => query, orderBy: () => query, all: () => rows }
      return query
    },
  },
}))

beforeEach(() => { io.china = false })

describe('usage source before the first recorded start', () => {
  it.each([
    [false, '{"platformModel":null}', 'byok'],
    [false, '{"platformModel":{"modelId":"glm-5.3-flash"}}', 'gugu'],
    [true, '{"platformModel":null}', 'gugu'],
    [true, '{"platformModel":{"modelId":"glm-5.3-flash"}}', 'gugu'],
    [false, '{"platformModel":"broken"}', null],
    [true, '{}', null],
  ])('China %s, stored choice %s: %s', (china, choice, source) => {
    io.china = china
    io.choice = choice
    expect(readSourceSpansByProviderSession().get('provider')?.fallback).toBe(source)
  })
})
