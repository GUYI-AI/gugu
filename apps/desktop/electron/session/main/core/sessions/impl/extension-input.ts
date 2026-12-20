import { randomUUID } from 'node:crypto';
import type { NativeInputAck, NativeInputFrame } from '@gugu/session-core/agents/native-input';
import { agentHookService } from '@main/core/agent-hooks/agent-hook-service';
import type { HookInputChannel, HookInputSource } from '@main/core/agent-hooks/hook-server';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { log } from '@main/lib/logger';
import type { LifecycleSession } from '@shared/core/sessions/sessions';
import type { Pty } from '../../pty/pty';
import { MAX_WAIT_MS, type EngineInput } from './keystroke-injection';

/**
 * The host end of a terminal leg's native input (`agents/native-input.ts`): each spawn's extension holds a long poll
 * on the hook server, and a message for that spawn is handed to it as one frame and read when its ack says the engine
 * took it. Nothing here writes to the PTY.
 *
 * The same wait as typed input, and the same 15 s: a message waits for the engine to take the first turn it was given
 * (`EngineInput.awaitsFirstTurn`) and for the extension to be polling. A first turn that never starts fails the message
 * visibly; an extension that is not polling by then answers not-ready (the message stays unread, and the extension's
 * next poll pulls the inbox again); a PTY that exits answers not-ready.
 */

type Handover = {
  frame: NativeInputFrame;
  settle(ack: NativeInputAck): void;
  fail(error: Error): void;
  /** From the first handover: no ack within the engine-input wait settles it as unknown (see `handOut`). */
  ackDeadline?: ReturnType<typeof setTimeout>;
};

type Connection = {
  /** The open poll, waiting for a frame. */
  poll: ((frame: NativeInputFrame) => void) | null;
  /** The native session the extension's last poll named. */
  nativeSessionId: string | null;
  /** Frames in order; the first is handed out (again, to each new poll) until its ack. */
  queue: Handover[];
  /** Callers waiting for a poll to be open. */
  pollWaiters: Set<() => void>;
  /** A message went away not-ready while no poll was open: the next poll tells the session it can take it now. */
  missed: boolean;
  onBack: (() => void) | null;
};

class ExtensionInputChannels implements HookInputChannel {
  private readonly bySource = new Map<string, Connection>();
  private serving = false;

  private connection(sourceId: string): Connection {
    let connection = this.bySource.get(sourceId);
    if (!connection) {
      connection = { poll: null, nativeSessionId: null, queue: [], pollWaiters: new Set(), missed: false, onBack: null };
      this.bySource.set(sourceId, connection);
    }
    return connection;
  }

  /** This spawn's channel came back after it missed a message: `onBack` makes the session pull it again. */
  track(sourceId: string, onBack: () => void): () => void {
    // The hook server takes polls once the first terminal with a native input is up.
    if (!this.serving) {
      agentHookService.setInputChannel(this);
      this.serving = true;
    }
    this.connection(sourceId).onBack = onBack;
    // The terminal ended with a frame not acked: whether the engine took it is unknown (never a refusal). The session
    // lifecycle reconciles it by its id against the harness's own record.
    return () => this.forget(sourceId, new Error('The terminal session ended before it answered for this message'));
  }

  poll({ sourceId }: HookInputSource, nativeSessionId: string | null, held: AbortSignal): Promise<NativeInputFrame | null> {
    const connection = this.connection(sourceId);
    connection.nativeSessionId = nativeSessionId;
    return new Promise((resolve) => {
      if (!nativeSessionId) {
        held.addEventListener('abort', () => resolve(null), { once: true });
        return;
      }
      this.polled(connection);
      const next = connection.queue[0];
      if (next) {
        this.handOut(connection, next, resolve);
        return;
      }
      const give = (frame: NativeInputFrame) => {
        if (connection.poll === give) connection.poll = null;
        resolve(frame);
      };
      connection.poll = give;
      held.addEventListener('abort', () => {
        if (connection.poll !== give) return;
        connection.poll = null;
        resolve(null);
      }, { once: true });
    });
  }

  /** The extension is polling with a session: whoever waits for it goes on, and a missed message is pulled again. */
  private polled(connection: Connection): void {
    for (const wake of connection.pollWaiters) wake();
    connection.pollWaiters.clear();
    if (connection.missed) {
      connection.missed = false;
      connection.onBack?.();
    }
  }

  ack({ sourceId }: HookInputSource, ack: NativeInputAck): void {
    const connection = this.bySource.get(sourceId);
    const handover = connection?.queue[0];
    if (!connection || !handover || handover.frame.key !== ack.key) {
      log.warn('ExtensionInput: ack for a frame this spawn was not handed', { sourceId, key: ack.key });
      return;
    }
    connection.queue.shift();
    handover.settle(ack);
    this.handNext(connection);
  }

  /** The head goes to the open poll, if there is one. */
  private handNext(connection: Connection): void {
    const next = connection.queue[0];
    if (next && connection.poll) this.handOut(connection, next, connection.poll);
  }

  /**
   * Hand a frame to a poll. From its first handover it has the same wait the engine has for any input
   * (`MAX_WAIT_MS`): an ack that has not come by then settles it as unknown — the engine may hold it, so never a
   * refusal — and it leaves the line, so what comes after it goes on. The session lifecycle records an unknown row,
   * starts the session again for the rows behind it, and reconciles this one by its id against the harness's record.
   */
  private handOut(connection: Connection, handover: Handover, give: (frame: NativeInputFrame) => void): void {
    handover.ackDeadline ??= setTimeout(() => {
      const at = connection.queue.indexOf(handover);
      if (at < 0) return;
      connection.queue.splice(at, 1);
      handover.fail(new Error(`The terminal's extension did not answer for this message within ${MAX_WAIT_MS / 1000} s`));
      if (at === 0) this.handNext(connection);
    }, MAX_WAIT_MS);
    give(handover.frame);
  }

  /** Wait for an open poll naming a native session, up to `deadline`. false = none came (or the PTY exited). */
  async whenPolling(sourceId: string, deadline: Promise<void>): Promise<boolean> {
    const connection = this.connection(sourceId);
    // A poll is open, or the extension is working on a frame and polls again right after its ack.
    if (connection.nativeSessionId && (connection.poll || connection.queue.length > 0)) return true;
    let wake!: () => void;
    const polled = new Promise<true>((resolve) => { wake = () => resolve(true); });
    connection.pollWaiters.add(wake);
    const outcome = await Promise.race([polled, deadline.then(() => false as const)]);
    connection.pollWaiters.delete(wake);
    if (!outcome) connection.missed = true;
    return outcome;
  }

  /** Hand one message over and resolve at its ack. */
  submit(sourceId: string, message: { id: string; text: string }): Promise<NativeInputAck> {
    const connection = this.connection(sourceId);
    const frame: NativeInputFrame = { key: randomUUID(), id: message.id || randomUUID(), text: message.text };
    return new Promise((resolve, reject) => {
      // A frame handed out and not acked is offered again to each next poll under the same id, and the harness answers a
      // repeated id with what it already holds; its ack deadline (`handOut`) or the terminal ending settles it otherwise.
      const handover: Handover = {
        frame,
        settle: (ack) => { clearTimeout(handover.ackDeadline); resolve(ack); },
        fail: (error) => { clearTimeout(handover.ackDeadline); reject(error); },
      };
      connection.queue.push(handover);
      if (connection.queue.length === 1) this.handNext(connection);
    });
  }

  private forget(sourceId: string, error: Error): void {
    const connection = this.bySource.get(sourceId);
    if (!connection) return;
    this.bySource.delete(sourceId);
    for (const wake of connection.pollWaiters) wake();
    for (const handover of connection.queue) handover.fail(error);
  }
}

export const extensionInputChannels = new ExtensionInputChannels();

/** A refusal before the engine took anything (`delivery-rejection.ts`): visible, and not read. */
function rejectedBeforeAdmission(message: string): Error {
  return Object.assign(new Error(message), { deliveryRejectedBeforeAdmission: true });
}

/**
 * Deliver one message through the spawn's extension. `beforeAdmission` is asked right before the frame is handed
 * over, after every wait.
 */
export async function submitThroughExtension(args: {
  pty: Pty;
  session: LifecycleSession;
  sourceId: string;
  message: { id: string; text: string };
  beforeAdmission?: () => void;
  engineInput?: EngineInput;
}): Promise<{ status: 'not-ready' } | { status: 'accepted'; messageId: string; nativeReceiptId: string }> {
  if (!args.message.text.trim()) throw rejectedBeforeAdmission('An empty message has nothing to deliver');
  const name = getPlugin(args.session.providerId).metadata.name;
  let expire!: () => void;
  const deadline = new Promise<void>((resolve) => { expire = resolve; });
  const timer = setTimeout(expire, MAX_WAIT_MS);
  let exited = false;
  args.pty.onExit(() => {
    exited = true;
    expire();
  });
  try {
    if (args.engineInput?.awaitsFirstTurn()) {
      const started = await Promise.race([args.engineInput.whenInputTaken().then(() => true), deadline.then(() => false)]);
      if (exited) return { status: 'not-ready' };
      if (!started) {
        throw rejectedBeforeAdmission(
          `${name} did not start the first turn it was given within ${MAX_WAIT_MS / 1000} s, so this message was not handed to it.`,
        );
      }
    }
    if (!(await extensionInputChannels.whenPolling(args.sourceId, deadline)) || exited) {
      log.warn('ExtensionInput: the extension is not polling; the message stays unread', {
        sessionId: args.session.id,
        providerId: args.session.providerId,
        messageId: args.message.id,
        exited,
      });
      return { status: 'not-ready' };
    }
  } finally {
    clearTimeout(timer);
  }
  args.beforeAdmission?.();
  const ack = await extensionInputChannels.submit(args.sourceId, args.message);
  if (!ack.ok) throw rejectedBeforeAdmission(`${name} refused the message: ${ack.error}`);
  return { status: 'accepted', messageId: args.message.id, nativeReceiptId: ack.nativeId };
}
