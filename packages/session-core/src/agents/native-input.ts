/**
 * The native input contract of a terminal leg: how a Gugu message gets into the session a person sees in a harness's
 * TUI without typing a single key into its PTY. A leg declares it with `sessionpage.tui.nativeInput` and stays a
 * `local-session` leg: the host keeps the same delivery owner, readiness and first-turn admission, and only the last
 * step changes, from typed keys to the harness's own submit call.
 *
 * The wire is the host's hook server, with the credentials the harness was spawned with (`GUGU_HOOK_PORT`,
 * `GUGU_HOOK_TOKEN`, `GUGU_PTY_ID`). An extension loaded into the harness holds one long poll at a time
 * ({@link NATIVE_INPUT_POLL_PATH}); the host answers it with one {@link NativeInputFrame}, the extension submits it and
 * posts one {@link NativeInputAck} before it polls again.
 *
 * Rules every leg keeps:
 * 1. The ack is the read. `ok: true` means the engine's own input channel holds the message: it is in the engine's
 *    queue, the TUI shows it, and nobody has to send it again. The host records the read at that moment, never later
 *    (not when the turn that takes it starts — that waits for a tool to finish) and never earlier (not when the frame
 *    is handed over).
 * 2. Gugu decides whether a busy agent gets it now; the extension submits what it is handed at once, steering it into
 *    the running work where the harness can (a message that has to wait for idle is held by the host, not here).
 * 3. `ok: false` is a refusal before admission: the delivery fails visibly and stays unread.
 * 4. Every message has one identity for life: the frame `id` is the host's own durable id for that delivery (a chat
 *    message's inbox unit is a session-lifecycle row, created once with its frozen source rows; a pull that sees the
 *    same messages again finds that row, it never makes a second one). The extension passes it to the harness as the
 *    harness's own message id, and a repeat of an id it already submitted must answer the same ack instead of
 *    submitting it twice.
 * 5. A frame that was handed out and not acked is offered again, with the same `id`, to each next poll. It has the same
 *    wait the engine has for any input (the host's engine-input wait): with no ack by then, or if the terminal ends
 *    first, its outcome is unknown, never a refusal, and it leaves the line so later messages go on. The session
 *    lifecycle records the unknown row, starts the session again for the rows behind it, and reconciles the row by its
 *    `id` against the harness's own record (`readNativeInputTail`): there, it is read; absent, it stays for the person
 *    to resend.
 * 6. No poll open within the wait = the channel is not there: the host answers not-ready and the message stays unread.
 *
 * How each harness meets it:
 *
 * | | OpenCode 2.x (server plugin) | pi (extension in the TUI process) |
 * |---|---|---|
 * | poll | `setup(ctx)` | after `session_start`, closed on `session_shutdown` |
 * | submit | `ctx.session.prompt({ sessionID, id, text, delivery: 'steer' })` | `pi.sendUserMessage(text, streaming ? { deliverAs: 'steer' } : undefined)` |
 * | ok (read) | it returns the `Inbox.User` (`session.inbox.enqueued`) | the call returns without throwing: the message is in the session's own queue |
 * | nativeId | the inbox item id (`msg_gugu_` + the frame id) | none: the frame id |
 * | refusal | `prompt` rejects (conflict, invalid request, session not found) | the call throws (the extension catches it itself: pi folds extension errors into its own log) |
 * | repeat id | OpenCode returns the original item for a repeated id | the extension remembers the ids it submitted |
 * | the turn it starts | `session.inbox.delivered { inboxID }` | `message_start` (role user) |
 *
 * oh-my-pi is pi with a Promise from `sendUserMessage` and `PromptDroppedError` as its refusal.
 */

/** GET, held open up to {@link NATIVE_INPUT_POLL_HOLD_MS}: 200 with one frame, or 204 to poll again. */
export const NATIVE_INPUT_POLL_PATH = '/input';
/** POST one {@link NativeInputAck} as JSON. */
export const NATIVE_INPUT_ACK_PATH = '/input-ack';
/** How long the host holds a poll with nothing to hand over; the extension polls again at once. */
export const NATIVE_INPUT_POLL_HOLD_MS = 20_000;
/** The query parameter a poll names the harness's current native session with; without one the poll is not ready. */
export const NATIVE_INPUT_SESSION_PARAM = 'session';

export type NativeInputFrame = {
  /** This handover; the ack names it. */
  key: string;
  /** The Gugu message's id (the extension puts it in its harness's id format). A repeat of it is the same message. */
  id: string;
  text: string;
};

export type NativeInputAck =
  | { key: string; ok: true; nativeId: string }
  | { key: string; ok: false; error: string };

