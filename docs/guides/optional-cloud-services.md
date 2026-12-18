# Optional official services

Supabase identity, messages, device permissions and the local agent runtime are the community core. Official hosting,
official models, billing, feedback, team organization and mobile push are optional services an installation may or may not run.

The client does not decide this at build time. At startup each process (Electron main and every renderer window) reads
`public.capabilities()` from the backend it is connected to. The answer names the services the installation offers:

```json
{ "release": "20261215190000", "capabilities": ["billing", "platform_models", "cloud_computer", "..."] }
```

A community installation answers no capabilities, so every entry below is absent rather than failing when used.

| Capability | What the client shows or calls only when it is offered |
|---|---|
| `platform_models` | Official model catalog and credentials, voice input, account tools |
| `cloud_computer` | Cloud computer and platform-held connection credentials |
| `billing` | Membership, credits and usage, referral prompts, device free credits, team credits and top-up, team model funding, dashboard links and dashboard-handoff |
| `team_org` | Team accounts: team context, team panel and settings, team menu credits; account migration into a team; team read tools for agents (also need `billing`). Without it a team-marked account is served as a personal one |
| `mobile_push` | iOS and Android remote registration and original-session push cleanup. Local notification cleanup and Auth sign-out remain available without push. |
| `feedback` | Feedback actions, diagnostic collection, private uploads and report submission |
| `collab_files` | Live documents in chat folders (the collaborative document service at `/files/`). Without it, opening a document live is refused (`unavailable`) rather than shown empty; a document's text is read through the attachments function, which answers it from the service where there is one and from the folder row where there is not |

Code reads capabilities through `packages/core/src/cloud/optionalServices.ts`: `useCapability(name)` (or
`useCapabilityAnswer(name)` where "not answered yet" must wait) in React (`apps/desktop/src/lib/installationCapabilities.ts`),
`capabilityOffered(name)` on async paths, which waits for the answer. A sync check (`hasCapability`) is false until the
answer arrives, so it belongs only where it is asked again later: at a call, or under a subscription
(`followInstallationCapabilities`). Nothing reads it once at startup and keeps the result. A failed read is logged and
retried, never guessed.

Every call to an Edge Function that the community backend does not ship must pass one of these checks, or be listed as
pending with its reason (today: phone agents on Android and iOS, and account deletion until it moves into the community
backend). `tests/unit/core/optionalServiceGates.test.ts` finds every call site in every client language (TypeScript,
JavaScript, Swift, Kotlin, Java): an official function named as a string or a path, a function name built at run time,
and the functions client passed on under another name. Each site must be listed with the check that admits it, placed
just above the call (comments, trailing or block, do not count) or named in the one entry that reaches it. Outside what
it can see: a path assembled from pieces that are each not a function path, a check whose result is thrown away, and a
functions client reached by bracket access (`client['functions']`) or reflection (`Reflect.get`), and lines where comment
stripping misreads the code: the continuation lines of a multi-line template literal, and a regex literal that contains
a quote or a comment marker. The same test lists every place that reaches the document service (its address, its protocol name): a live
connection exists only for a document granted after the `collab_files` check.

"Not answered yet" is never "not offered": nothing that removes data, keeps a credential on this computer or otherwise
changes durable state decides from a sync check that may still be false for that reason. Such paths await
`capabilityOffered`; while the installation cannot be read they fail and decide nothing.

The answer is also the only source for whether a service exists. Platform-kept credentials are kept on this computer only
when the answer lacks `cloud_computer`; with it, a gateway 404 or `not_open` is a failed request, reported as such, and
changes nothing on the device.

Feature names decide visibility only. The server still checks every operation and remains authoritative for paid access.
