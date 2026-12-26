/**
 * Reads whether Claude Code's sandbox (`sandbox.enabled`) is on for one folder, with the Agent SDK's `resolveSettings`
 * over every tier the CLI reads there: managed, user, project and local. A process of its own for the same reason as
 * claude-managed-settings-worker.ts (the SDK costs about 83 MB).
 */
import { pathToFileURL } from 'node:url';
import { disconnectWorker, sendWorkerReply } from '../../../../foundation/worker-reply.ts';

type ResolveSettings = (options: { cwd: string }) => Promise<{ effective: { sandbox?: { enabled?: unknown } } }>;

process.once('message', (request: { sdkEntry: string; cwd: string }) => {
  void import(/* @vite-ignore */ pathToFileURL(request.sdkEntry).href)
    .then((sdk: { resolveSettings: ResolveSettings }) => sdk.resolveSettings({ cwd: request.cwd }))
    .then(({ effective }) => sendWorkerReply({ enabled: effective.sandbox?.enabled === true }), (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      disconnectWorker(error instanceof Error ? error : new Error(String(error)));
    });
});
