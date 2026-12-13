// Synthetic libwebp frames: a translucent 128×64 frame then an opaque one.
export const canonicalTestSticker = () => {
  const le = (n: number, size: number) => { const bytes = Buffer.alloc(size); bytes.writeUIntLE(n, 0, size); return bytes }
  const chunk = (tag: string, bytes: Buffer) => Buffer.concat([Buffer.from(tag), le(bytes.length, 4), bytes, Buffer.alloc(bytes.length % 2)])
  const full = ['QUxQSAoAAAABB1CyiAhERP8DVlA4IEgAAACwBACdASqAAEAAPpVKok0lpCMiIQgAsBKJaQB2AAAS8bzW19OnTp06dOnTp0cAAP7sl4//ra9t4ZQf//EOdDnQ5kkAAAAAAAA=',
    'VlA4IEYAAACwBACdASqAAEAAPpVKok0lpCMiIQgAsBKJaQB2AAARaiVea2vp06dOnTp06b4AAP7sJl/+IXextv//gN18Wy+AAAAAAAAA']
  const canvas = Buffer.concat([Buffer.from([18, 0, 0, 0]), le(127, 3), le(63, 3)])
  const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', canvas), chunk('ANIM', Buffer.alloc(6)),
    ...full.map((pixels, i) => chunk('ANMF', Buffer.concat([Buffer.alloc(6), le(127, 3), le(63, 3), le(100 + i * 50, 3), Buffer.from([2]), Buffer.from(pixels, 'base64')])))])
  return Buffer.concat([Buffer.from('RIFF'), le(body.length, 4), body])
}
