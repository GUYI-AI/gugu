// generate_image: the picture is saved in this machine's file store and handed over by its path, never as bytes.
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error — the injected MCP server is an untyped .mjs; the runtime import works.
import { callTool, TOOL_DEFS } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const contextWith = (generateImage: unknown, guguHome = mkdtempSync(join(tmpdir(), 'gen-image-'))) => ({
  kind: 'social', supabaseUrl: 'https://db.example.test', anonKey: '', agentId: 'agent-1', getAccessToken: async () => '', guguHome, generateImage,
})

describe('generate_image', () => {
  it('saves the picture read-only in the file store and answers with its path, type and size', async () => {
    const asked: unknown[] = []
    const context = contextWith({ available: () => true, run: async (input: unknown) => {
      asked.push(input); return { bytes: PNG, contentType: 'image/png', model: 'image-cheap', price_cny: 0.16 }
    } })
    const out = JSON.parse(String(await callTool(context, 'generate_image', { prompt: 'a red fox' }, {})))
    expect(asked).toEqual([{ prompt: 'a red fox', size: '1024x1024' }])
    expect(out).toMatchObject({ content_type: 'image/png', size_bytes: PNG.length, model: 'image-cheap', price_cny: 0.16 })
    expect(out.file_path.startsWith(join(context.guguHome, 'file-store'))).toBe(true)
    expect(out.file_path).toMatch(/\/[0-9a-f]{64}\/image-[0-9a-f]{12}\.png$/)
    expect(new Uint8Array(readFileSync(out.file_path))).toEqual(PNG)
    expect(statSync(out.file_path).mode & 0o222).toBe(0)
    expect(JSON.stringify(out)).not.toContain(Buffer.from(PNG).toString('base64'))
  })

  it('changes a picture read from its path, with the chosen model and options; a file that is no picture is refused', async () => {
    const asked: Array<Record<string, unknown>> = []
    const context = contextWith({ available: () => true, run: async (input: Record<string, unknown>) => {
      asked.push(input); return { bytes: PNG, contentType: 'image/png', model: 'image-other', price_cny: 0.3 }
    } })
    const original = join(context.guguHome, 'fox.png')
    writeFileSync(original, PNG)
    await callTool(context, 'generate_image', { prompt: 'make it blue', image_path: original, model: 'image-other', options: { quality: 'high' } }, {})
    expect(asked).toEqual([{ prompt: 'make it blue', size: '1024x1024', model: 'image-other', options: { quality: 'high' },
      image: { bytes: PNG, contentType: 'image/png' } }])
    const notes = join(context.guguHome, 'notes.png')
    writeFileSync(notes, 'not a picture')
    await expect(callTool(context, 'generate_image', { prompt: 'p', image_path: notes }, {})).rejects.toThrow('notes.png is not a PNG, JPEG or WebP picture')
    expect(asked).toHaveLength(1)
  })

  it('media_models lists picture models from the image service and video models from the video service', async () => {
    const image = { available: () => true, run: async () => { throw new Error('not called') }, models: async () => ({ modality: 'image', default: 'i' }) }
    const video = { available: () => true, run: async () => { throw new Error('not called') }, models: async () => ({ modality: 'video', default: 'v' }) }
    const context = { ...contextWith(image), generateVideo: video }
    expect(JSON.parse(String(await callTool(context, 'media_models', { modality: 'image' }, {})))).toEqual({ modality: 'image', default: 'i' })
    expect(JSON.parse(String(await callTool(context, 'media_models', { modality: 'video' }, {})))).toEqual({ modality: 'video', default: 'v' })
    await expect(callTool({ ...context, generateImage: { ...image, available: () => false } }, 'media_models', { modality: 'image' }, {}))
      .rejects.toThrow('Image generation is unavailable')
  })

  it('without a granted image route it refuses before anything runs', async () => {
    let ran = false
    const context = contextWith({ available: () => false, run: async () => { ran = true } })
    await expect(callTool(context, 'generate_image', { prompt: 'p' }, {})).rejects.toThrow('Image generation is unavailable')
    expect(ran).toBe(false)
  })

  it('its schema takes a prompt and one of three sizes, and options that leave those alone', () => {
    const tool = (TOOL_DEFS as Array<{ name: string; schema: { safeParse: (value: unknown) => { success: boolean } } }>)
      .find((one) => one.name === 'generate_image')!
    expect(tool.schema.safeParse({ prompt: 'p', size: '1536x1024' }).success).toBe(true)
    expect(tool.schema.safeParse({ prompt: 'p', size: '512x512' }).success).toBe(false)
    expect(tool.schema.safeParse({ prompt: '' }).success).toBe(false)
    // The price is estimated for the size and format the tool sets, so options cannot change them.
    expect(tool.schema.safeParse({ prompt: 'p', options: { quality: 'high' } }).success).toBe(true)
    expect(tool.schema.safeParse({ prompt: 'p', options: { size: '4096x4096' } }).success).toBe(false)
    expect(tool.schema.safeParse({ prompt: 'p', options: { response_format: 'url' } }).success).toBe(false)
  })
})
