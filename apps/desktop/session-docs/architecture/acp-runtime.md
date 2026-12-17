# ACP Runtime Architecture

The ACP runtime is the domain service that serves the ACP API contract. It owns
the host-scoped dependencies needed to run provider ACP sessions, but it should
not mix cross-session routing with per-session state projection.

## Ownership

- `AcpRuntime` is the composition root. It wires the ACP API contract to shared
  ports, the managed connection source, and the session manager.
- `SessionManager` owns cross-session lifecycle: session creation, routing ACP
  `sessionId`s to conversation cells, process cleanup, and the sessions-list live
  model.
- `SessionCell` owns one session: the state machine, transcript reducer,
  per-session live models, permission broker, prompt queue effects, and turn
  quiescence.
- The ACP connection source owns provider processes through `createManagedSource`.
  Processes are keyed by provider and workspace and can host multiple ACP sessions.
- Models under `packages/session-core/src/acp/models/` are the shared vocabulary for
  reducer output, live model state, and the public ACP API contract.
- Runtime implementation code lives under `packages/session-runtime/src/acp-agents/`; core keeps
  the contract, models, reducer vocabulary, errors, and transport ports.
- Node host adapters live behind explicit Node-only subpaths:
  `@gugu/session-runtime/acp-agents/node` for the ACP child-process bootstrap and attachment
  store, and `@gugu/session-core/pty/node` for the lazy `node-pty` spawner.

```mermaid
flowchart TD
  subgraph api [ACP API]
    commands[Commands]
    liveModels[LiveModels]
    queries[Queries]
  end
  subgraph runtime [Runtime]
    root[AcpRuntime]
    manager[SessionManager]
  end
  subgraph session [Session Cell]
    machine[SessionMachine]
    reducer[Transcript Reducer]
    state[Per-session LiveModels]
  end
  subgraph connection [Connection]
    source[ConnectionSource]
    ports[AgentPorts]
  end
  agent[ACP Agent]

  commands --> root --> manager --> machine
  machine --> source --> agent
  agent --> ports --> reducer
  reducer --> state --> liveModels
  manager --> liveModels
  reducer --> queries
```

## Command and Read Paths

Commands enter through the API and are routed by `AcpRuntime` to the
`SessionManager`. Lifecycle commands such as starting and stopping sessions are
handled by the manager because there is no cell before a session exists. Session
commands are routed to an existing `SessionCell`, where the pure
`SessionMachine` decides whether the command is valid and emits effects for the
cell to interpret.

Provider updates move in the opposite direction. The connection handler receives
ACP callbacks, normalizes raw `SessionUpdate`s through the provider's enrich
hook, and asks the `SessionManager` to route the event to a cell. The cell folds
the event through the reducer and publishes changed slices through live models.

Provider `sessionId` persistence is owned by the host that consumes the ACP API.
The runtime returns the session id from `startSession` and `resumeSession`; desktop
persists that returned value at the client boundary instead of using a child-to-host
callback.

`editCurrentPrompt` and `exportACPTranscript` are intentionally contract-only
placeholders for now. Workspace-server stubs should keep typechecking against
the contract, but core does not serve implementations until those workflows are
designed.

## Process Hosting

[The ACP host](../../electron/session/main/core/acp/runtime-process/host.ts)
uses `lazyWorker` with `desktopWorkerPath('acp')`. The
[worker manifest](../../electron/session/main/desktop-workers.mts) supplies
the entry, and [harnessWorkerHost](../../electron/session/main/harness-worker-host.ts)
uses Electron's utility process on desktop.

The worker calls `bootAcpRuntimeProcess()` from
`@gugu/session-runtime/acp-agents/node`, which constructs
`AcpRuntime`, a machine-scoped `AgentPluginHost`, `ChildAcpProcessHost`,
`LocalAttachmentStore`, and `NodePtySpawner`. The `AgentPluginHost` owns the
runtime process's plugin registry, execution context, plugin filesystem, env, home
directory, host dependency manager, and spawn-context cache; ACP-specific
resources such as process handles, ACP ports, terminal management, attachment
storage, and session cells stay inside the ACP runtime. Each host owns a worker
manifest that maps the ACP worker id to the emitted child-process entry path for
that host's build.

The host injects the concrete plugin registry so `@gugu/session-runtime` can
resolve plugins without importing `@gugu/session-plugins`.

Worker output backpressure counts the parent's acknowledgements (one per turn of
the parent's event loop), so the same mechanism works over a Node IPC channel and a
utility `parentPort`.

The standalone [server launcher](../../../../scripts/gugu-server/launcher.mjs)
starts `dist-electron/server.js` using the Node executable shipped with the server.
The [build entry list](../../../../scripts/build/product-build-entries.mts)
distinguishes this entry from the desktop window and worker entries.
The headless session host and worker processes still run the Electron binary with
`ELECTRON_RUN_AS_NODE`, so the packaged app keeps the `runAsNode` fuse enabled
(see [electron-fuses.cjs](../../../../scripts/build/electron-fuses.cjs)).

## Models and protocol changes

Use the schemas in [the ACP model package](../../../../packages/session-core/src/acp/models/)
for domain data. Wire-facing model changes are protocol changes. Update the
contract, its producers, its consumers and affected tests together.
Keep transport envelopes such as history pages, terminal output stream events
and runtime errors in the ACP API layer. See the [repository rules](../../../../AGENTS.md)
for version compatibility.
