// A picture in a message, fetched by main for the reader (@@@web-image): only public hosts, every redirect checked again,
// no cookies or Referer, only an image, at most 20 MB.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ fetch: vi.fn<(url: URL, init: RequestInit) => Promise<Response>>() }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('@gugu/core/shared/egress', () => ({ egress: { fetch: (url: URL, init: RequestInit) => calls.fetch(url, init) } }))

const { fetchWebImage } = await import('../../../../apps/desktop/electron/web-image-host')

const png = (size = 4) => new Response(new Uint8Array(size), { status: 200, headers: { 'content-type': 'image/png' } })
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } })

beforeEach(() => calls.fetch.mockReset())

describe('fetchWebImage', () => {
  it('reads a public picture without cookies or Referer, following no redirect by itself', async () => {
    calls.fetch.mockResolvedValueOnce(png())
    const got = await fetchWebImage('https://pics.example.org/a.png')
    expect(got.contentType).toBe('image/png')
    expect(got.bytes.byteLength).toBe(4)
    const [url, init] = calls.fetch.mock.calls[0]!
    expect(String(url)).toBe('https://pics.example.org/a.png')
    expect(init).toMatchObject({ redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer' })
  })

  it('never asks a private address, directly or through a redirect', async () => {
    for (const href of ['http://192.168.1.2/a.png', 'http://localhost/a.png', 'http://nas.local/a.png', 'file:///etc/passwd', 'https://u:p@pics.example.org/a.png']) {
      await expect(fetchWebImage(href)).rejects.toThrow(/public web addresses/)
    }
    expect(calls.fetch).not.toHaveBeenCalled()
    calls.fetch.mockResolvedValueOnce(redirect('http://10.0.0.1/a.png'))
    await expect(fetchWebImage('https://pics.example.org/a.png')).rejects.toThrow(/public web addresses/)
    expect(calls.fetch).toHaveBeenCalledTimes(1)
  })

  it('follows a public redirect, at most five', async () => {
    calls.fetch.mockResolvedValueOnce(redirect('/b.png')).mockResolvedValueOnce(png())
    await fetchWebImage('https://pics.example.org/a.png')
    expect(String(calls.fetch.mock.calls[1]![0])).toBe('https://pics.example.org/b.png')
    calls.fetch.mockReset()
    calls.fetch.mockResolvedValue(redirect('https://pics.example.org/loop.png'))
    await expect(fetchWebImage('https://pics.example.org/a.png')).rejects.toThrow(/too many/)
    expect(calls.fetch).toHaveBeenCalledTimes(6)
  })

  it('refuses what is not a picture, or larger than 20 MB', async () => {
    calls.fetch.mockResolvedValueOnce(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    await expect(fetchWebImage('https://pics.example.org/a.png')).rejects.toThrow(/Not a picture/)
    calls.fetch.mockResolvedValueOnce(png(20 * 1024 ** 2 + 1))
    await expect(fetchWebImage('https://pics.example.org/a.png')).rejects.toThrow(/20 MB/)
  })
})
