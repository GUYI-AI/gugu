import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { parseCompat, pickRelease } from './pairing';

/**
 * The bridge the app ships and the pairing table it ships move together. With no cached table (a fresh
 * machine), the bundled table decides which bridge a current Claude CLI gets; if that table does not know
 * the bundled bridge, every current CLI is paired with an older release and downloads it on first use,
 * and the model catalog and the first chat wait on that download. Bump `@gugu-acp/compat` with the bridge.
 */
/** The Claude plugin's `acp.bridge.compat` (asserted in impl/claude/acp.test.ts). */
const CLAUDE_BRIDGE_KEY = 'claude-agent-acp-v2';

describe('bundled Claude bridge pairing', () => {
  it('pairs the newest Claude CLI with the bundled bridge', () => {
    const require = createRequire(import.meta.url);
    const bridge = require('@agentclientprotocol/claude-agent-acp/package.json') as { version: string };
    const compat = require('@gugu-acp/compat/package.json') as { gugu?: { compat?: unknown } };
    const table = parseCompat(compat.gugu?.compat);
    const releases = table.bridges[CLAUDE_BRIDGE_KEY];
    expect(releases, `@gugu-acp/compat has no ${CLAUDE_BRIDGE_KEY} cell`).toBeDefined();
    expect(pickRelease(releases!, '99999.0.0').release.version).toBe(bridge.version);
  });
});
