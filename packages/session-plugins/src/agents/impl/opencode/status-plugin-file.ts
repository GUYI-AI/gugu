/** Carries the session a resumed terminal opens, so the plugin can name it before its first turn. */
export const OPENCODE_RESUMED_SESSION_ENV = 'GUGU_OPENCODE_RESUMED_SESSION';
/** Carries the first message of a 2.x terminal; its own `--prompt` is not used, see `FIRST_PROMPT_CONTENT`. */
export const OPENCODE_FIRST_PROMPT_ENV = 'GUGU_OPENCODE_FIRST_PROMPT';

/**
 * The OpenCode plugin of a terminal session, embedded as a string constant: it reports the session's turns to Gugu and
 * is the session's native input (`@gugu/session-core/agents/native-input`). It runs inside the OpenCode server the
 * terminal starts (2.x `setup`; 1.x is below the terminal's runtime floor). It is the `index.js` of a directory the
 * config names by absolute path: nothing is installed and nothing is written to the workspace.
 * The posted bodies are the ones `parseOpencodeHook` reads.
 */
export const OPENCODE_STATUS_PLUGIN_CONTENT = `\
/* global AbortSignal, fetch, process, setTimeout */

function hookUrl(path) {
  return \`http://127.0.0.1:\${process.env.GUGU_HOOK_PORT}\${path}\`;
}

function hookHeaders(extra) {
  return { 'X-Gugu-Token': process.env.GUGU_HOOK_TOKEN, 'X-Gugu-Pty-Id': process.env.GUGU_PTY_ID, ...extra };
}

const hooked = () => Boolean(process.env.GUGU_HOOK_PORT && process.env.GUGU_HOOK_TOKEN && process.env.GUGU_PTY_ID);

async function post(type, body) {
  if (!hooked()) return;
  try {
    await fetch(hookUrl('/hook'), {
      method: 'POST',
      headers: hookHeaders({ 'Content-Type': 'application/json', 'X-Gugu-Event-Type': type }),
      body: JSON.stringify(body),
      // Later events wait for this one, and the host answers only once it has handled it.
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // Reporting must never interrupt OpenCode.
  }
}

// Events are handled one at a time: the host must see a turn's edges in the order they happened.
function createReporter(readSession, onRoot) {
  const isRoot = new Map();
  let queue = Promise.resolve();

  // A subagent's turn is not this session's turn.
  async function root(sessionID) {
    if (!isRoot.has(sessionID)) {
      const session = await readSession(sessionID);
      isRoot.set(sessionID, !session.parentID);
    }
    return isRoot.get(sessionID);
  }

  return (sessionID, hook) => {
    if (!hook || typeof sessionID !== 'string' || !sessionID.startsWith('ses')) return queue;
    queue = queue
      .then(async () => {
        if (!(await root(sessionID))) return;
        if (hook[0] === 'start') {
          onRoot(sessionID);
          await post('session', { sessionId: sessionID });
        }
        await post(hook[0], hook[1]);
      })
      .catch((error) => console.error('[gugu-status]', error));
    return queue;
  };
}

function mapV2(type, data) {
  switch (type) {
    case 'session.execution.started':
      return ['start', {}];
    case 'session.execution.succeeded':
      return ['stop', {}];
    case 'session.execution.interrupted':
      return ['stop', { outcome: 'cancelled' }];
    case 'session.execution.failed':
      return ['error', { message: data.error?.message }];
    case 'session.renamed':
      return ['title', { title: data.title }];
    case 'permission.asked':
      return ['wait', { waitKind: 'approval', waitId: data.id, title: data.action }];
    case 'permission.replied':
      return ['wait_resolved', { waitId: data.requestID }];
    case 'form.created':
      return ['wait', { waitKind: 'question', waitId: data.form.id, title: data.form.title }];
    case 'form.replied':
    case 'form.cancelled':
      return ['wait_resolved', { waitId: data.id }];
    default:
      return undefined;
  }
}

// Messages Gugu hands this session (agents/native-input.ts): each is submitted to the session the person sees and
// answered with what OpenCode made of it. The ack is the read, so it says only what OpenCode said.
// \`input.repoll()\` ends the poll in flight, so a poll that named no session yet does not sit out its hold once one starts.
async function takeInput(ctx, stopped, sessionNow, input) {
  while (!stopped.signal.aborted) {
    let frame;
    const poll = new AbortController();
    input.repoll = () => poll.abort();
    try {
      const session = sessionNow();
      const query = session ? \`?session=\${encodeURIComponent(session)}\` : '';
      const signal = AbortSignal.any([stopped.signal, poll.signal]);
      const response = await fetch(hookUrl(\`/input\${query}\`), { headers: hookHeaders({}), signal });
      if (response.status !== 200) {
        // 204: nothing for now. Anything else: the host is restarting or refused us; do not spin.
        if (response.status !== 204) await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      frame = await response.json();
    } catch {
      if (!stopped.signal.aborted && !poll.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    input.repoll = () => {};
    let ack;
    try {
      // The same id again (a frame offered again after a lost ack) returns the item OpenCode already holds. Gugu's id is
      // kept whole inside it: that is how a later check of OpenCode's own records finds this message.
      const item = await ctx.session.prompt({
        sessionID: sessionNow(),
        id: \`msg_gugu_\${frame.id}\`,
        text: frame.text,
        delivery: 'steer',
      });
      ack = { key: frame.key, ok: true, nativeId: item.id };
    } catch (error) {
      ack = { key: frame.key, ok: false, error: String(error?.message ?? error) };
    }
    // An ack that did not land (no answer, or one that is not ok): the host offers the same frame to the next poll, and
    // OpenCode answers it with the same item. Not at once: each offer is a prompt OpenCode runs again, so a host whose
    // acks keep failing waits as after a failed poll.
    const landed = await fetch(hookUrl('/input-ack'), {
      method: 'POST',
      headers: hookHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(ack),
      signal: AbortSignal.timeout(5000),
    }).then((response) => response.ok, () => false);
    if (!landed && !stopped.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export default {
  id: 'gugu-status',

  async setup(ctx) {
    // The session this terminal opened: a resumed one is named before its first turn, a new one at its first start.
    let rootSession = process.env.${OPENCODE_RESUMED_SESSION_ENV} || null;
    if (rootSession) await post('session', { sessionId: rootSession });
    const stopped = new AbortController();
    const input = { repoll: () => {} };
    const report = createReporter((sessionID) => ctx.session.get({ sessionID }), (sessionID) => {
      if (rootSession === sessionID) return;
      rootSession = sessionID;
      input.repoll();
    });
    (async () => {
      for await (const { type, data } of ctx.event.subscribe({ signal: stopped.signal })) {
        report(data.sessionID ?? data.form?.sessionID, mapV2(type, data));
      }
    })().catch((error) => {
      if (!stopped.signal.aborted) console.error('[gugu-status]', error);
    });
    if (hooked()) void takeInput(ctx, stopped, () => rootSession, input);
    return () => stopped.abort();
  },
};
`;

/**
 * @@@first-prompt - the 2.x terminal's own `--prompt` is sent as soon as any model is listed, which can be before the
 * session's config is applied. The message then goes to OpenCode's own online model instead of the one Gugu
 * configured: 10 of 30 starts on 2.4.3, 13 of 30 on 2.5.1, 19 of 20 on 2.0.19 (2026-12-11). Plugins named by the config
 * load after it is applied, so this waits until `gugu-status` is listed, then opens the session itself.
 */
const FIRST_PROMPT_CONTENT = `\
/* global process, setTimeout */

async function openSession(ctx, text) {
  const location = ctx.data.location.default();
  const deadline = Date.now() + 60_000;
  while (!(await ctx.client.plugin.list({ location })).data.some((plugin) => plugin.id === 'gugu-status')) {
    if (Date.now() > deadline) throw new Error('OpenCode did not finish loading its configuration');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const { id } = await ctx.client.session.create({ location });
  await ctx.client.session.prompt({ sessionID: id, text });
  ctx.ui.router.navigate({ type: 'session', sessionID: id });
}

export default {
  id: 'gugu-status',

  setup(ctx) {
    const text = process.env.${OPENCODE_FIRST_PROMPT_ENV};
    // A reload of this plugin must not send it again.
    delete process.env.${OPENCODE_FIRST_PROMPT_ENV};
    if (!text) return;
    openSession(ctx, text).catch((error) =>
      ctx.ui.dialog.alert({ title: \`First message not sent: \${error?.message ?? error}\`, message: text })
    );
  },
};
`;

export const OPENCODE_STATUS_PLUGIN_FILES = {
  'package.json': JSON.stringify({ name: 'gugu-status', type: 'module', exports: { '.': './index.js', './server': './index.js', './tui': './tui.js' } }),
  'index.js': OPENCODE_STATUS_PLUGIN_CONTENT,
  'tui.js': FIRST_PROMPT_CONTENT,
};
