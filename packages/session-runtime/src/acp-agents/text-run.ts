import { decodeConfigOptions, withDeclaredCategories } from '@gugu/session-core/acp';
import type { AcpProcessHost } from '@gugu/session-core/acp/node';
import type {
  AcpAgentApi,
  AcpClient,
  AcpTextOnlyRun,
  AgentHostAcpSpawn,
  IAcpBehavior,
  LiveSettingsCapability,
} from '@gugu/session-core/agents/plugins';
import { noopLogger, type LogFields, type Logger } from '@gugu/session-shared/logger';
import { createScope } from '@gugu/session-wire/util';
import { createAcpAgentConnection, type AcpAgentConnection } from './connection/acp-agent-connection';

/**
 * `tool` = it tried to act; `mode` = it could not be put in the mode that asks first; `model` = it would not run the
 * model asked for. None of these gives a result.
 */
export type AcpTextRunFailure = 'start' | 'mode' | 'model' | 'tool' | 'failed' | 'exited' | 'empty';

export class AcpTextRunError extends Error {
  constructor(
    readonly reason: AcpTextRunFailure,
    message: string,
  ) {
    super(message);
    this.name = 'AcpTextRunError';
  }
}

export type AcpTextRun = {
  text: string;
  /** The harness's own name of the model that answered, when it reports one. */
  model?: string;
};

type Option = { value: string; name: string };
type SelectOption = { id: string; category: string; currentValue: string | null; options: Option[] };

function selectOptions(raw: readonly unknown[] | null | undefined, live: LiveSettingsCapability | undefined): SelectOption[] {
  const flatten = (items: readonly unknown[]): Option[] =>
    items.flatMap((item) => {
      const entry = item as { value?: string; name?: string; options?: unknown[] };
      if (entry.options) return flatten(entry.options);
      return entry.value === undefined ? [] : [{ value: entry.value, name: entry.name ?? entry.value }];
    });
  return withDeclaredCategories(decodeConfigOptions(raw ?? []), live)
    .filter((option) => option.type === 'select')
    .map((option) => {
      const select = option as unknown as { id: string; category?: string; currentValue?: string; options: unknown[] };
      return {
        id: select.id,
        category: select.category ?? '',
        currentValue: select.currentValue ?? null,
        options: flatten(select.options),
      };
    });
}

async function enterMode(
  agent: AcpAgentApi,
  sessionId: string,
  modeId: string,
  options: SelectOption[],
  modes: { currentModeId?: string; availableModes?: ReadonlyArray<{ id: string }> } | null | undefined,
): Promise<void> {
  const option = options.find((item) => item.category === 'mode' && item.options.some((mode) => mode.value === modeId));
  if (option) {
    if (option.currentValue === modeId) return;
    if (agent.setSessionConfigOption) {
      await agent.setSessionConfigOption({ sessionId, configId: option.id, value: modeId });
      return;
    }
  }
  if (modes?.currentModeId === modeId) return;
  if (modes?.availableModes?.some((mode) => mode.id === modeId) && agent.setSessionMode) {
    await agent.setSessionMode({ sessionId, modeId });
    return;
  }
  throw new AcpTextRunError('mode', `the agent offers no '${modeId}' mode`);
}

/**
 * Puts the run on the session's model, the way a session start does (`set_config_option`; a harness that takes the id
 * without listing models declares its `configId`). If that cannot be done nothing is asked: the harness's default may
 * be another provider, and the prompt must not go there. A harness that lists its models must end up on one of them:
 * the one asked for, or, for a spelling it does not list, the one it resolves that to (Claude: `claude-sonnet-5-6` ⇒
 * `sonnet`). An unlisted id handed straight back is a harness taking anything (CodeBuddy), not a model it has.
 */
async function chooseModel(
  agent: AcpAgentApi,
  sessionId: string,
  wanted: string | undefined,
  options: SelectOption[],
  declaredConfigId: string | undefined,
): Promise<string | undefined> {
  const option = options.find((item) => item.category === 'model');
  const named = (value: string | null, from = option) => from?.options.find((item) => item.value === value)?.name ?? value ?? undefined;
  if (!wanted || wanted === option?.currentValue) return named(option?.currentValue ?? null);
  const refused = (why: string) => new AcpTextRunError('model', `the agent cannot run the model '${wanted}': ${why}`);
  const configId = option?.id ?? declaredConfigId;
  if (!configId || !agent.setSessionConfigOption) throw refused('it has no model setting');
  const response = await agent.setSessionConfigOption({ sessionId, configId, value: wanted })
    .catch((error: unknown) => { throw refused(error instanceof Error ? error.message : String(error)); });
  if (!option) return wanted;
  const after = selectOptions(response?.configOptions, undefined).find((item) => item.id === configId);
  const listed = (value: string) => option.options.some((item) => item.value === value);
  const running = after?.currentValue ?? (listed(wanted) ? wanted : null);
  const onIt = running !== null && listed(running) && (running === wanted || !listed(wanted));
  if (!onIt) throw refused(running === null || running === wanted ? 'it does not offer it' : `it stayed on '${running}'`);
  return named(running);
}

/**
 * @@@plain-text - Some CLIs read `@` in a prompt as their own syntax. The text goes to them with each one followed by a
 * zero-width space, which comes out of the answer again (as the character or as its JSON escape).
 */
const asPlainText = (text: string) => text.replaceAll('@', '@\u200B');
const fromPlainText = (text: string) => text.replace(/@(?:\u200B|\\u200[bB])/g, '@');

/** The log until `closed`: what a harness says after it has the text may repeat it, so none of that is written. */
function logUntil(closed: () => boolean, logger: Logger): Logger {
  const write = (level: 'debug' | 'info' | 'warn' | 'error') => (message: string, fields?: LogFields) => {
    if (!closed()) logger[level](message, fields);
  };
  return {
    level: logger.level,
    debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error'),
    child: (bindings) => logUntil(closed, logger.child(bindings)),
  };
}

/**
 * @@@text-only-run - One prompt to a harness, one text answer, nothing left behind. It is not a session: nothing is
 * recorded, the harness gets no MCP server, every permission request is refused, the first tool call ends the run and
 * throws the answer away, and the process tree is stopped before this returns. What keeps the tools from running at
 * all is the harness's own `IAcpBehavior.textOnly`, which the caller passes in with a scratch directory as `cwd`.
 */
export async function runAcpTextPrompt(
  deps: { host: Pick<AcpProcessHost, 'spawn' | 'spawnTerminal'>; behavior: IAcpBehavior; logger?: Logger },
  input: {
    providerId: string;
    spawn: AgentHostAcpSpawn;
    textOnly: AcpTextOnlyRun;
    liveSettings?: LiveSettingsCapability;
    model?: string;
    prompt: string;
    signal: AbortSignal;
  },
): Promise<AcpTextRun> {
  const logger = deps.logger ?? noopLogger;
  input.signal.throwIfAborted();

  const answer = new Map<string, string>();
  const turn = Promise.withResolvers<void>();
  // Every step below is raced against this one promise: a tool call, an exit or the caller's abort ends them all.
  turn.promise.catch(() => {});
  let prompted = false;
  let running = false;

  const client: AcpClient = {
    sessionEvent: ({ event }) => {
      switch (event.kind) {
        case 'tool_call':
        case 'tool_update':
        case 'subagent':
        case 'async_task':
          turn.reject(new AcpTextRunError('tool', 'the agent tried to use a tool'));
          return;
        case 'message': {
          if (!prompted || event.role !== 'assistant') return;
          const key = event.messageId ?? '';
          answer.set(key, event.contentMode === 'replace' ? event.text : (answer.get(key) ?? '') + event.text);
          return;
        }
        case 'agent_state':
          if (!prompted) return;
          if (event.state === 'running') running = true;
          if (event.state !== 'idle') return;
          if (event.error || event.stopReason === 'error') {
            turn.reject(new AcpTextRunError('failed', 'the agent reported an error'));
          } else if (running) turn.resolve();
          return;
        default:
          return;
      }
    },
    requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
    createElicitation: () => ({ action: 'decline' }),
  };

  const scope = createScope({ label: 'acp-text-run' });
  const aborted = () => turn.reject(input.signal.reason);
  input.signal.addEventListener('abort', aborted, { once: true });
  const step = <T>(work: Promise<T>): Promise<T> => Promise.race([work, turn.promise.then(() => work)]);
  let connection: AcpAgentConnection | undefined;
  try {
    const connecting = createAcpAgentConnection(
      { host: deps.host, behavior: deps.behavior, logger: logUntil(() => prompted, logger) },
      {
        providerId: input.providerId,
        spawn: input.spawn,
        scope,
        connectionKey: `text-run:${input.providerId}`,
        buildClient: () => client,
        onClosed: (exit) => {
          const how = `the agent exited (${exit.exitCode ?? exit.signal})`;
          turn.reject(new AcpTextRunError('exited', (!prompted && exit.stderrTail?.trim()) || how));
        },
      },
    );
    const connected = await step(connecting);
    if (!connected.success) {
      throw new AcpTextRunError('start', connected.error.cause?.message ?? connected.error.type);
    }
    connection = connected.data;
    const { agent } = connection;
    const session = await step(agent.newSession({
      cwd: input.spawn.cwd,
      mcpServers: [],
      ...(input.textOnly.sessionMeta ? { _meta: input.textOnly.sessionMeta } : {}),
    }));
    const sessionId = session.sessionId;
    const options = selectOptions(session.configOptions, input.liveSettings);
    if (input.textOnly.modeId) await step(enterMode(agent, sessionId, input.textOnly.modeId, options, session.modes));
    const model = await step(chooseModel(agent, sessionId, input.model, options, input.liveSettings?.model?.configId));
    prompted = true;
    agent.prompt({ sessionId, prompt: [{ type: 'text', text: asPlainText(input.prompt) }] })
      .catch(() => turn.reject(new AcpTextRunError('failed', 'the agent refused the prompt')));
    await turn.promise;
    const text = fromPlainText([...answer.values()].join('\n').trim());
    if (!text) throw new AcpTextRunError('empty', 'the agent answered nothing');
    return { text, ...(model ? { model } : {}) };
  } finally {
    input.signal.removeEventListener('abort', aborted);
    // A connect still in flight is ended by its scope; a ready one gets the tree stop.
    await connection?.stopProcess().catch((error: unknown) => logger.warn('text run: the agent process did not stop', { error: String(error) }));
    await scope.dispose();
  }
}
