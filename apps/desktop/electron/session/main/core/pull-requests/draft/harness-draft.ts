import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeAgentSpawnEnv } from '@gugu/session-core/agents/agent-run-context';
import { AcpTextRunError, runAcpTextPrompt, type AcpTextRunFailure } from '@gugu/session-runtime/acp-agents';
import { ChildAcpProcessHost } from '@gugu/session-runtime/acp-agents/node';
import { resolveLocalAcpSpawnContext } from '@main/core/acp/transport/local-acp-process-host';
import { legConfigRootEnv } from '@main/core/agents/harness-model-catalog-wiring';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { log } from '@main/lib/logger';
import type { PullRequestDraftError, PullRequestDraftFailure } from '@shared/core/pull-requests/pull-request-draft';

const FAILURES: Record<AcpTextRunFailure, PullRequestDraftFailure> = {
  start: 'harness_start',
  mode: 'harness_failed',
  model: 'model_unavailable',
  tool: 'harness_tool',
  failed: 'harness_failed',
  exited: 'harness_failed',
  empty: 'unusable',
};

export type HarnessDraftAnswer =
  | { ok: true; text: string; model: string | null }
  | { ok: false; error: PullRequestDraftError };

/** The harness's way to answer with no tool to call, if it has a measured one. */
export function textOnlyHarness(providerId: string) {
  const plugin = getPlugin(providerId);
  const behavior = plugin.capabilities.acp.kind === 'supported' ? plugin.behavior.acp : undefined;
  return behavior?.textOnly
    ? { plugin, behavior, textOnly: behavior.textOnly }
    : null;
}

/**
 * Asks the session's own harness, on the session's account and model, for one text answer. A separate process in an
 * empty scratch directory: the session itself, its history and the session list are not touched.
 */
export async function draftWithHarness(input: {
  providerId: string;
  sessionId: string;
  model?: string;
  prompt: string;
  signal: AbortSignal;
}): Promise<HarnessDraftAnswer> {
  const { providerId, sessionId, signal } = input;
  const harness = textOnlyHarness(providerId);
  if (!harness) return { ok: false, error: { type: 'unsupported_harness' } };
  const { plugin, behavior, textOnly } = harness;

  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'gugu-pr-draft-')));
  try {
    for (const [name, content] of Object.entries(textOnly.files ?? {})) await writeFile(join(cwd, name), content);
    const { cli, agentEnv, runContext } = await resolveLocalAcpSpawnContext(providerId, undefined, { sessionId, cwd });
    signal.throwIfAborted();
    const spawn = behavior.buildSpawn({
      cwd,
      env: agentEnv,
      cli,
      ...(runContext.acpAdapterEntry ? { adapterEntry: runContext.acpAdapterEntry } : {}),
      ...(runContext.connectionArgs ? { connectionArgs: runContext.connectionArgs } : {}),
    });
    const run = await runAcpTextPrompt(
      { host: new ChildAcpProcessHost(), behavior, logger: log },
      {
        providerId,
        spawn: {
          ...spawn,
          args: [...spawn.args, ...(textOnly.args ?? [])],
          cwd,
          env: composeAgentSpawnEnv(runContext, {
            providerEnv: spawn.env,
            hostInjections: [legConfigRootEnv(providerId, 'acp'), textOnly.env],
          }),
        },
        textOnly,
        liveSettings: plugin.capabilities.acp.kind === 'supported' ? plugin.capabilities.acp.liveSettings : undefined,
        model: input.model,
        prompt: input.prompt,
        signal,
      },
    );
    return { ok: true, text: run.text, model: run.model ?? null };
  } catch (error) {
    // The caller reads its own signal for a timeout or a cancel.
    if (signal.aborted) throw error;
    log.warn('pr draft: the harness gave no answer', { providerId, sessionId, error });
    // Anything thrown before the run is the harness not starting: not installed, a broken copy, no usable account.
    return { ok: false, error: { type: error instanceof AcpTextRunError ? FAILURES[error.reason] : 'harness_start' } };
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch((error: unknown) => {
      log.warn('pr draft: scratch directory not removed', { cwd, error });
    });
  }
}
