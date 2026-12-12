import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionCapabilityBundle, SessionPromptBlocks } from '@gugu/session-core/agents/plugins';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CLAUDE_GUGU_CAPABILITY_PACKAGE,
  CODEX_GUGU_CAPABILITY_PACKAGE,
  OPENCODE_GUGU_CAPABILITY_PACKAGE,
  PI_GUGU_CAPABILITY_PACKAGE,
  pluginRegistry,
} from '../registry';

/**
 * Pins how the session materializers that render the prompt blocks themselves (claude, codex, kimi,
 * mimocode, pi) join them: platform block first, identity block second, nothing in between; and,
 * where a `delivered` list is reported, it names exactly the non-empty blocks in that order.
 * The assertions read the whole materialization, so they hold whichever field carries the prompt.
 */
const CWD = mkdtempSync(join(tmpdir(), 'gugu-prompt-blocks-pin-'));
afterAll(() => rmSync(CWD, { recursive: true, force: true }));

const PLATFORM = 'PLATFORM-BLOCK-PIN.';
const IDENTITY = 'IDENTITY-BLOCK-PIN.';
const PROVIDERS = ['claude', 'codex', 'kimi', 'mimocode', 'pi'] as const;

function bundle(promptBlocks: SessionPromptBlocks): SessionCapabilityBundle {
  return {
    mcpServers: [],
    env: {
      GUGU_HOME: join(CWD, 'gugu-home'),
      HOME: join(CWD, 'home'),
      CODEX_HOME: join(CWD, 'home', '.codex'),
    },
    model: null,
    autonomy: null,
    promptBlocks,
    packages: [
      CLAUDE_GUGU_CAPABILITY_PACKAGE,
      CODEX_GUGU_CAPABILITY_PACKAGE,
      OPENCODE_GUGU_CAPABILITY_PACKAGE,
      PI_GUGU_CAPABILITY_PACKAGE,
    ],
  } as SessionCapabilityBundle;
}

describe.each(PROVIDERS)('%s prompt blocks', (providerId) => {
  const provider = pluginRegistry.get(providerId)!;
  const surfaces = provider.capabilities.sessionBundle.surfaces;
  const render = (surface: (typeof surfaces)[number], blocks: SessionPromptBlocks) =>
    JSON.stringify(
      provider.behavior.sessionBundle!.materialize({ surface, lifecycle: 'fresh', cwd: CWD }, bundle(blocks)),
    );

  it('joins platform then identity, and reports the delivered blocks in that order', () => {
    let carried = 0;
    for (const surface of surfaces) {
      const both = render(surface, { platform: PLATFORM, identity: IDENTITY });
      const platformOnly = render(surface, { platform: PLATFORM });
      const identityOnly = render(surface, { identity: IDENTITY });
      const none = render(surface, {});

      if (both.includes(PLATFORM)) {
        carried += 1;
        expect(both, `${providerId}@${surface}`).toContain(PLATFORM + IDENTITY);
        expect(identityOnly, `${providerId}@${surface}`).toContain(IDENTITY);
        expect(identityOnly, `${providerId}@${surface}`).not.toContain(PLATFORM);
        expect(platformOnly, `${providerId}@${surface}`).not.toContain(IDENTITY);
      }
      expect(none, `${providerId}@${surface}`).not.toContain('-BLOCK-PIN.');
      if (both.includes('"delivered":["platform"')) {
        expect(both, `${providerId}@${surface}`).toContain('"delivered":["platform","identity"]');
        expect(platformOnly, `${providerId}@${surface}`).toContain('"delivered":["platform"]');
        expect(identityOnly, `${providerId}@${surface}`).toContain('"delivered":["identity"]');
      }
    }
    // Anti-vacuity: every provider here carries the prompt on at least one leg.
    expect(carried, `${providerId} legs carrying the prompt`).toBeGreaterThan(0);
  });
});
