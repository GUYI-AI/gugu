// China edition: a face keeps its AI notice bottom-centre, where a round crop does not cut it off.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))
// @ts-expect-error — the injected MCP server is an untyped .mjs; the runtime import works.
import { callTool, TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'
import { EXPERT_GUIDE } from '../../../../apps/desktop/electron/mcp/expert-guide'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

const drawn = async (args: Record<string, unknown>) => {
  const asked: Array<Record<string, unknown>> = []
  await callTool({
    kind: 'social', supabaseUrl: 'https://db.example.test', anonKey: '', agentId: 'agent-1', getAccessToken: async () => '',
    guguHome: mkdtempSync(join(tmpdir(), 'gen-image-')),
    generateImage: { available: () => true, run: async (input: Record<string, unknown>) => {
      asked.push(input); return { bytes: PNG, contentType: 'image/png', model: 'image-cheap', price_cny: 0.16 }
    } },
  }, 'generate_image', args, {})
  return asked[0]!
}

describe('generate_image for a face', () => {
  it('asks the image route to draw the notice bottom-centre, keeping the other options', async () => {
    expect(await drawn({ prompt: 'a fox', for_avatar: true })).toEqual({ prompt: 'a fox', size: '1024x1024', options: { extra_fields: { aigc_label_position: 'bottom_center' } } })
    expect((await drawn({ prompt: 'a fox', for_avatar: true, options: { quality: 'high', extra_fields: { seed: 7 } } })).options)
      .toEqual({ quality: 'high', extra_fields: { seed: 7, aigc_label_position: 'bottom_center' } })
  })

  it('leaves any other picture as it was', async () => {
    expect(await drawn({ prompt: 'a fox' })).toEqual({ prompt: 'a fox', size: '1024x1024' })
    expect(await drawn({ prompt: 'a fox', for_avatar: false })).toEqual({ prompt: 'a fox', size: '1024x1024' })
  })

  it('is asked for where the tool is chosen, and by the expert guide', () => {
    expect((TOOL_DEFS as Array<{ name: string; description: string }>).find((tool) => tool.name === 'generate_image')!.description).toContain('for_avatar: true')
    expect(EXPERT_GUIDE.text).toContain('generate_image (for_avatar: true)')
  })
})
