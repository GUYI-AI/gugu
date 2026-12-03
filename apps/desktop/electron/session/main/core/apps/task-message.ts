import { workspaceSession } from '@shared/extensions/app-runtime-protocol';
import type { BridgeCaller } from './app-bridge';

type TaskMessageIntent = 'pause' | 'continue';
/** A fixed conversation shortcut, never an arbitrary message or a selected target. */
function taskMessageIntent(args: Record<string, unknown>): TaskMessageIntent {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'intent')
    || args.intent !== 'pause' && args.intent !== 'continue') {
    throw Object.assign(new Error('A task message accepts only intent: pause or continue'), { code: 'invalid' });
  }
  return args.intent;
}

/** Host-owned words; Apps choose an intent but cannot supply text. */
function taskMessageText(intent: TaskMessageIntent, locale: string): string {
  return locale.toLowerCase().startsWith('zh')
    ? intent === 'pause' ? '请暂停。' : '请继续。'
    : intent === 'pause' ? 'Please pause.' : 'Please continue.';
}

/** A person's click in this task's App page sends a host-owned ordinary message, never Stop. */
export async function sendTaskMessage(caller: BridgeCaller, args: Record<string, unknown>, locale: string,
  deliver: (page: NonNullable<BridgeCaller['binding']>, text: string) => Promise<unknown>): Promise<void> {
  if (caller.kind !== 'page' || caller.gesture !== true || !caller.binding
    || caller.binding.operator.kind !== 'person' || !workspaceSession(caller.binding)) {
    throw Object.assign(new Error('A task message needs a person’s click in a bound task page'), { code: 'denied' });
  }
  const intent = taskMessageIntent(args);
  // Capture before the first await: rebinding a page cannot redirect this click to another task.
  const page = { ...caller.binding };
  await deliver(page, taskMessageText(intent, locale));
}
