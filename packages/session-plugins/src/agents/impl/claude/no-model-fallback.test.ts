import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SessionModelCapability } from '@gugu/session-core/agents/plugins';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformModel } from './platform-model';

/**
 * A refused platform turn is sent once: Claude Code does not resend the refused context.
 *
 * Runs the real Claude Code binary (the one the Agent SDK ships for this platform) with exactly what
 * `platformModel.load` hands it, against a Messages stub that answers the picked model with a safeguard
 * refusal and answers any other model normally. Claude Code's defaults resend a refused turn twice: once on the
 * same model ("continuing once with that noted") and once on another model (devdb 12-05: claude-sonnet-5-5 →
 * claude-sonnet-5, UI still showing 5.5). Each resend carries the whole conversation and is billed again. The
 * control arms prove the stub still triggers each resend; if a Claude Code upgrade changes any arm, this test
 * goes red.
 */
const PICKED = 'claude-sonnet-5-5';
const OTHER = 'claude-sonnet-5';
const NO_FALLBACK_KEYS = ['CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK'];
const NO_RETRY_KEYS = ['CLAUDE_CODE_DISABLE_REFUSAL_RETRY'];

function bundledClaude(): string {
  const fromPlugins = createRequire(import.meta.url);
  const fromAdapter = createRequire(fromPlugins.resolve('@agentclientprotocol/claude-agent-acp/package.json'));
  const fromSdk = createRequire(fromAdapter.resolve('@anthropic-ai/claude-agent-sdk'));
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  return join(dirname(fromSdk.resolve(`${pkg}/package.json`)), exe);
}

function startStub(seen: string[]): Promise<Server> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [PICKED, OTHER].map((id) => ({ type: 'model', id, display_name: id })), has_more: false }));
        return;
      }
      if (req.url?.split('?')[0] !== '/v1/messages') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'stub' } }));
        return;
      }
      const body = JSON.parse(raw || '{}') as { model?: string };
      const model = (body.model ?? '').replace(/\[[^\]]*\]$/, '');
      seen.push(model);
      const refuse = model === PICKED;
      const events: [string, unknown][] = [
        ['message_start', { type: 'message_start', message: { id: 'msg_stub', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: refuse ? '' : `served-by:${model}` } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: refuse
          ? { stop_reason: 'refusal', stop_sequence: null, stop_details: { type: 'refusal', category: 'cyber', explanation: 'stub refusal' } }
          : { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
        ['message_stop', { type: 'message_stop' }],
      ];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function runTurn(baseUrl: string, dropKeys: readonly string[]): Promise<{ is_error?: boolean; result?: string }> {
  const load = platformModel.load({
    dialect: 'provider-env',
    model: PICKED,
    platformProvider: { baseUrl: `${baseUrl}/v1`, apiKey: 'stub-token' },
    platformSettingsEnv: { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: 'stub-token', ANTHROPIC_API_KEY: '' },
    platformModels: [{ id: PICKED, displayName: 'Claude Sonnet 5.5' }, { id: OTHER, displayName: 'Claude Sonnet 5' }],
  } as SessionModelCapability);
  const settings = load.settingsOverride as { env: Record<string, string> };
  const drop = <T extends Record<string, string>>(env: T) => Object.fromEntries(Object.entries(env).filter(([key]) => !dropKeys.includes(key)));
  const home = mkdtempSync(join(tmpdir(), 'gugu-no-fallback-'));
  try {
    const settingsPath = join(home, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ ...settings, env: drop(settings.env) }));
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(bundledClaude(), ['-p', 'say hi', '--output-format', 'json', '--settings', settingsPath], {
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '', ...drop(load.spawnEnv ?? {}), DISABLE_TELEMETRY: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', () => (stdout.trim() ? resolve(stdout) : reject(new Error(`claude printed no result; stderr: ${stderr}`))));
    });
    return JSON.parse(out);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe('claude platform session: a refused turn is not resent', () => {
  const seen: string[] = [];
  let server: Server;
  let baseUrl: string;
  beforeAll(async () => {
    server = await startStub(seen);
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('control: without the platform switch Claude Code resends the refused turn on another model', async () => {
    seen.length = 0;
    const result = await runTurn(baseUrl, NO_FALLBACK_KEYS);
    expect(seen).toContain(OTHER);
    expect(result.result).toBe(`served-by:${OTHER}`);
  }, 60_000);

  it('control: without the platform switch Claude Code resends the refused turn on the same model', async () => {
    seen.length = 0;
    await runTurn(baseUrl, NO_RETRY_KEYS);
    expect(seen).toEqual([PICKED, PICKED]);
  }, 60_000);

  it('platform session: the refused turn is sent once, on the picked model, and ends as an error', async () => {
    seen.length = 0;
    const result = await runTurn(baseUrl, []);
    expect(seen).toEqual([PICKED]);
    expect(result.is_error).toBe(true);
  }, 60_000);
});
