# Optional official services

Supabase identity, messages, device permissions and the local agent runtime are the community core. Official hosting,
official models, billing, team organization and mobile push are optional services an installation may or may not run.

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
| `billing` | Membership, credits and usage, referral prompts, device free credits, team credits and top-up, team model funding |
| `team_org` | Account migration into a team; team read tools for agents (also need `billing`) |
| `mobile_push` | iOS and Android push registration |

Code reads capabilities through `packages/core/src/cloud/optionalServices.ts`: `useCapability(name)` in React
(`apps/desktop/src/lib/installationCapabilities.ts`), `capabilityOffered(name)` on async paths, `hasCapability(name)` on
sync paths. Until the first answer arrives nothing optional is offered; a failed read is logged and retried, never guessed.

Every call to an Edge Function that the community backend does not ship must pass one of these checks;
`tests/unit/core/optionalServiceGates.test.ts` enforces that for the list of official-only functions.

Feature names decide visibility only. The server still checks every operation and remains authoritative for paid access.
