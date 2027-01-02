import { join } from 'node:path';
import { nativeAskLaunch, type NativeAsk } from './capabilities/session-bundle-native-ask';

type Surface = 'acp' | 'tui' | 'app-server';
type Launched = { args: string[]; env: Record<string, string> };
type Client = { extMethod?(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> };
type Materialized = {
  argsAppend: readonly string[];
  env: Readonly<Record<string, string>>;
  artifacts: readonly { path: string; content: string; mode: number }[];
};
type Behaviors = {
  prompt?: { buildCommand(ctx: never): Launched };
  acp?: {
    buildSpawn(ctx: never): { args: string[]; env?: Record<string, string> };
    connect(io: never, toClient: (agent: never) => Client, context?: never): unknown;
  };
  sessionBundle?: { materialize(ctx: never, bundle: never): Materialized };
};

/**
 * The one place a `nativeAsk` declaration is applied, whatever the harness. Every harness's behaviour passes through
 * here when it is registered, so a terminal command, a chat spawn and a chat connection carry it whoever builds them.
 * Environment also goes into the materialization, which the server-backed terminal hosts start from.
 */
export function withNativeAskLaunch<T extends object>(
  harnessId: string,
  descriptor: { nativeAsk?: NativeAsk },
  behavior: T,
): T {
  const { prompt, acp, sessionBundle } = behavior as Behaviors;
  const tui = nativeAskLaunch(descriptor, 'tui');
  const chat = nativeAskLaunch(descriptor, 'acp');
  const reply = descriptor.nativeAsk?.acp?.kind === 'reply' ? descriptor.nativeAsk.acp : null;
  const adds = (launch: typeof tui) => launch.args.length > 0 || Object.keys(launch.env).length > 0;
  return {
    ...behavior,
    ...(prompt && adds(tui) && {
      prompt: {
        ...prompt,
        buildCommand: (ctx: object) => {
          const command = prompt.buildCommand({ ...ctx, nativeAskArgs: tui.args } as never);
          return { ...command, env: { ...command.env, ...tui.env } };
        },
      },
    }),
    ...(acp && (adds(chat) || reply) && {
      acp: {
        ...acp,
        buildSpawn: (ctx: never) => {
          const spawn = acp.buildSpawn(ctx);
          return { ...spawn, args: [...spawn.args, ...chat.args], env: { ...spawn.env, ...chat.env } };
        },
        ...(reply && {
          connect: (io: never, toClient: (agent: never) => Client, context?: never) =>
            acp.connect(io, (agent) => {
              const client = toClient(agent);
              return {
                ...client,
                extMethod: async (method: string, params: Record<string, unknown>) => {
                  if (method === reply.method) return { ...reply.response };
                  if (client.extMethod) return client.extMethod(method, params);
                  throw Object.assign(new Error('Method not found'), { code: -32601 });
                },
              };
            }, context),
        }),
      },
    }),
    ...(sessionBundle && {
      sessionBundle: {
        ...sessionBundle,
        materialize: (ctx: never, bundle: never) => {
          const made = sessionBundle.materialize(ctx, bundle);
          const { surface } = ctx as { surface: Surface };
          const { env } = nativeAskLaunch(descriptor, surface);
          const control = descriptor.nativeAsk?.[surface];
          if (control?.kind !== 'file') {
            return Object.keys(env).length > 0 ? { ...made, env: { ...made.env, ...env } } : made;
          }
          const guguHome = (bundle as { env: Record<string, string | undefined> }).env.GUGU_HOME?.trim();
          if (!guguHome) throw new Error(`${harnessId} requires bundle.env.GUGU_HOME to turn off its question tool`);
          // The content is fixed, so every session of this harness shares one file and a reattached terminal finds it.
          const path = join(guguHome, 'runtime-sessions', 'native-ask', `${harnessId}-${control.name}`);
          return {
            ...made,
            argsAppend: [...made.argsAppend, ...(control.arg.endsWith('=') ? [control.arg + path] : [control.arg, path])],
            artifacts: [...made.artifacts, { path, content: control.content, mode: 0o600 }],
          };
        },
      },
    }),
  };
}
