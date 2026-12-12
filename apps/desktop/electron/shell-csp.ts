import { createHash } from 'node:crypto'

// @@@shell-csp - The shell document (gugu-app://app/index.html) holds window.electronAPI; script injected into it is
// local code execution. The policy allows the app's own files plus the inline scripts the served page itself carries
// (theme first frame, engine-floor gate: hashed from the exact bytes served, so build transforms can't drift from it).
// Documents the shell creates without an address (srcdoc and about:blank frames, window.open children) inherit it.
const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi

export function shellContentSecurityPolicy(html: string): string {
  const hashes = [...html.matchAll(INLINE_SCRIPT)]
    .map(([, body]) => ` 'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`)
  return [`script-src 'self'${hashes.join('')}`, "object-src 'none'", "base-uri 'none'"].join('; ')
}
