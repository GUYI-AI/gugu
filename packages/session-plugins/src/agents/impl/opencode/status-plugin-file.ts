/** Carries the session a resumed terminal opens, so the plugin can name it before its first turn. */
export const OPENCODE_RESUMED_SESSION_ENV = 'GUGU_OPENCODE_RESUMED_SESSION';

/**
 * The OpenCode plugin that reports a terminal session's turns to Gugu, embedded as a string constant.
 *
 * One file for both majors, as Orca does it: 1.x calls `server` and hands it events, 2.x calls `setup` and lets it
 * subscribe. The event names are those of 1.18 and 2.4.3. The config names the file by absolute path, which both
 * import directly: nothing is installed and nothing is written to the workspace.
 * The posted bodies are the ones `parseOpencodeHook` reads.
 */
export const OPENCODE_STATUS_PLUGIN_CONTENT = `\
/* global fetch, process */

async function post(type, body) {
  const port = process.env.GUGU_HOOK_PORT;
  const token = process.env.GUGU_HOOK_TOKEN;
  const ptyId = process.env.GUGU_PTY_ID;
  if (!port || !token || !ptyId) return;
  try {
    await fetch(\`http://127.0.0.1:\${port}/hook\`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gugu-Token': token,
        'X-Gugu-Pty-Id': ptyId,
        'X-Gugu-Event-Type': type,
      },
      body: JSON.stringify(body),
    });
  } catch {
    // Reporting must never interrupt OpenCode.
  }
}

async function reportResumedSession() {
  const sessionId = process.env.${OPENCODE_RESUMED_SESSION_ENV};
  if (sessionId) await post('session', { sessionId });
}

// Events are handled one at a time: the host must see a turn's edges in the order they happened.
function createReporter(readSession) {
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
        if (hook[0] === 'start') await post('session', { sessionId: sessionID });
        await post(hook[0], hook[1]);
      })
      .catch((error) => console.error('[gugu-status]', error));
    return queue;
  };
}

const sessionOf = (properties) => properties.sessionID ?? properties.info?.id;

// OpenCode 1.x repeats \`busy\` on every step and sends \`idle\` after an error too, so only edges are reported.
function createV1Mapper() {
  const busy = new Set();
  const titles = new Map();
  return ({ type, properties = {} }) => {
    const sessionID = sessionOf(properties);
    switch (type) {
      case 'session.updated':
        if (titles.get(sessionID) === properties.info.title) return undefined;
        titles.set(sessionID, properties.info.title);
        return ['title', { title: properties.info.title }];
      case 'session.status':
        if (properties.status.type !== 'busy' || busy.has(sessionID)) return undefined;
        busy.add(sessionID);
        return ['start', {}];
      case 'session.idle':
        return busy.delete(sessionID) ? ['stop', {}] : undefined;
      case 'session.error':
        if (!busy.delete(sessionID)) return undefined;
        return properties.error?.name === 'MessageAbortedError'
          ? ['stop', { outcome: 'cancelled' }]
          : ['error', { message: properties.error?.data?.message }];
      case 'permission.asked':
        return ['wait', { waitKind: 'approval', waitId: properties.id, title: properties.permission }];
      case 'question.asked':
        return ['wait', { waitKind: 'question', waitId: properties.id }];
      case 'permission.replied':
      case 'question.replied':
      case 'question.rejected':
        return ['wait_resolved', { waitId: properties.requestID }];
      default:
        return undefined;
    }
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

export default {
  id: 'gugu-status',

  async server({ client }) {
    await reportResumedSession();
    const toHook = createV1Mapper();
    const report = createReporter(async (id) => (await client.session.get({ path: { id }, throwOnError: true })).data);
    return {
      event: ({ event }) => report(sessionOf(event.properties ?? {}), toHook(event)),
    };
  },

  async setup(ctx) {
    await reportResumedSession();
    const stopped = new AbortController();
    const report = createReporter((sessionID) => ctx.session.get({ sessionID }));
    (async () => {
      for await (const { type, data } of ctx.event.subscribe({ signal: stopped.signal })) {
        report(data.sessionID ?? data.form?.sessionID, mapV2(type, data));
      }
    })().catch((error) => {
      if (!stopped.signal.aborted) console.error('[gugu-status]', error);
    });
    return () => stopped.abort();
  },
};
`;
