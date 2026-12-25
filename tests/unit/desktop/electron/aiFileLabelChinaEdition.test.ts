import { expect, it, vi } from 'vitest'

vi.mock('@gugu/core/shared/region', async (original) => ({ ...await original<object>(), CN_BUILD: true }))

const { guguSessionSurfaceBlock } = await import('../../../../apps/desktop/electron/capability-bundle')

it('tells every session of the China edition to label the documents it writes', () => {
  for (const surface of ['acp', 'tui'] as const) expect(guguSessionSurfaceBlock(surface, 'claude', true)).toContain('内容由 AI 生成')
})
