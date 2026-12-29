const MAX_BYTES = 20 * 1024 ** 2

/**
 * The picture in a web site's answer, for a reader that keeps the bytes: an image of at most 20 MB. Read piece by piece,
 * and cancelled, which ends the download, as soon as it passes the limit, whatever length the answer declares.
 */
export async function webPictureBody(response: Response): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }> {
  const refuse = async (why: string): Promise<never> => {
    await response.body?.cancel()
    throw new Error(why)
  }
  if (!response.ok) return refuse(`The picture's site answered ${response.status}`)
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (!contentType.startsWith('image/')) return refuse(`Not a picture (${contentType || 'no type'})`)
  if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) return refuse('The picture is larger than 20 MB')
  const reader = response.body?.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel()
      throw new Error('The picture is larger than 20 MB')
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) { bytes.set(part, at); at += part.byteLength }
  return { bytes, contentType }
}
