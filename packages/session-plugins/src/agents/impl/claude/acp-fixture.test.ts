/** Historical claude ACP wire audit; native history has its own record-source fixtures. */

import {
  agentStateSchema,
  sessionPlansSchema,
  sessionConfigStateSchema,
  sessionUsageSchema,
  transcriptTurnSchema,
} from '@gugu/session-core/acp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { driveParser, loadFixture } from '../../../../tooling/fixtures/acp/drive-parser';
import { entitySnapshot } from '../../../../tooling/fixtures/acp/entity-snapshot';
import { createClaudeSessionDecoder } from './acp-transform';

const fixture = loadFixture(new URL('./fixtures/acp-transcript.json', import.meta.url));

function createParser() {
  return driveParser(fixture, { decode: createClaudeSessionDecoder() });
}

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2020-01-01T00:00:00.000Z'));
});

afterAll(() => {
  vi.useRealTimers();
});

describe('Claude ACP fixture parsing', () => {
  it('transcript', () => {
    const parser = createParser();
    expect(entitySnapshot({ committed: parser.history, active: parser.activeTurn })).toMatchSnapshot();
  });

  it('config', () => {
    const parser = createParser();
    expect(parser.config).toMatchSnapshot();
  });

  it('usage', () => {
    const parser = createParser();
    expect(parser.usage).toMatchSnapshot();
  });

  it('title', () => {
    const parser = createParser();
    expect(parser.title).toMatchSnapshot();
  });

  it('plan', () => {
    const parser = createParser();
    expect(parser.plan).toMatchSnapshot();
  });

  it('agents', () => {
    const parser = createParser();
    expect(parser.agents).toMatchSnapshot();
  });

  it('uses the tool name only on the connection that reported it', () => {
    const decode = createClaudeSessionDecoder();
    const independent = createClaudeSessionDecoder();
    const started = decode({ sessionUpdate: 'tool_call', toolCallId: 'job', name: 'Task', title: 'Task',
      status: 'pending', rawInput: { description: 'Read the files', model: 'default' } });
    expect(started).toMatchObject({ kind: 'tool_call', inputSummary: 'Read the files' });
    const result = {
      sessionUpdate: 'tool_call_update', toolCallId: 'job', status: 'completed',
      _meta: { claudeCode: { parentToolUseId: 'outer', toolResponse: {
        agentId: 'child', description: 'Read the files', isAsync: true, outputFile: 'child.log', resolvedModel: 'reported',
      } } },
    };
    expect(decode(result)).toMatchObject({
      kind: 'subagent', toolCallId: 'job', agentId: 'child', parentToolCallId: 'outer', title: 'Read the files',
      background: true, outputFile: 'child.log', model: 'reported',
    });
    expect(independent(result)).toMatchObject({ kind: 'tool_update', toolCallId: 'job', parentToolCallId: 'outer' });
  });

  it('keeps a confirmed rate limit while clearing the estimated context size', () => {
    const decode = createClaudeSessionDecoder();
    expect(decode({ sessionUpdate: 'usage_update', used: 500, size: 1_000, _meta: {
      '_claude/contextWindowEstimated': true,
      '_claude/rateLimit': { status: 'allowed_warning', rateLimitType: 'five_hour', resetsAt: 123, utilization: 0.8 },
    } })).toMatchObject({ kind: 'usage', usage: {
      contextUsed: 500, contextSize: 0,
      rateLimit: { status: 'allowed_warning', window: 'five_hour', resetsAt: 123_000, utilization: 0.8 },
    } });
    expect(decode({ sessionUpdate: 'session_info_update', _meta: { claudeCode: { transcriptPath: 'record.jsonl' } } }))
      .toEqual({ kind: 'transcript_path', path: 'record.jsonl' });
  });

  it('validates public model schemas', () => {
    const parser = createParser();
    expect(() => transcriptTurnSchema.array().parse(parser.history)).not.toThrow();
    expect(() => transcriptTurnSchema.nullable().parse(parser.activeTurn)).not.toThrow();
    expect(() => sessionConfigStateSchema.parse(parser.config)).not.toThrow();
    expect(() => sessionUsageSchema.nullable().parse(parser.usage)).not.toThrow();
    expect(() => sessionPlansSchema.nullable().parse(parser.plan)).not.toThrow();
    expect(() => agentStateSchema.array().parse(parser.agents)).not.toThrow();
  });
});
