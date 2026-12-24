// 字节 ↔ base64(分块过线的文件字节,与宿主那一侧 Buffer 的 base64 同一种编码)。
export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  // The engine's own encoder where it has one (WebKit from iOS 18.2): the frames of a 20 MB file took ~515 ms to encode
  // below in an iPhone simulator, ~5 ms natively, before any of them crossed to the native side.
  const own = bytes as Uint8Array & { toBase64?(): string };
  if (own.toBase64) return own.toBase64();
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
