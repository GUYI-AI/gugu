/** The person or the system refused the microphone: only the system settings change that. Any other failure: false. */
export function isMicrophoneDenied(error: unknown): boolean {
  return error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)
}
