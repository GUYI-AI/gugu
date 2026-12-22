# Voice input acceptance

One command plays a fixed set of clips through the desktop client's own transcription code and checks the text that
would land in the composer draft. It calls the real transcription service and spends credits, so it runs by hand
before a release, never in CI.

```sh
GUGU_SUPABASE_URL=… GUGU_SUPABASE_ANON_KEY=… pnpm voice:acceptance --session session.json [--only cough] [--private <dir>] [--model <id>]
```

`session.json` is a Supabase session (`access_token`, `user`) of a test account on the environment the URL points at.
Use a test project, not production.

## What runs

For each case, `run.ts` does what a recording in the app does:

- `createGatewayVoiceAccess` issues the ticket and opens the WebSocket. The model is the service's recommended one
  from `voice_models`, or `--model` when the service lists it (the transcription field shows which was used).
- `RealtimeTranscription` streams audio while recording and ends a segment every few seconds, at a quiet moment.
  It commits the live item there and uploads the same segment to the file transcription endpoint, whose text
  replaces the preview. Extended silence is omitted. Both requests use the test account's credits.
  If the service offers no live model, the recording goes on with the file endpoint alone, without a preview.
- `voice-language.ts` supplies the `transcription` fields for the case's setting, and the Simplified/Traditional
  conversion applied before text reaches the draft.

Each case runs on one connection. The clip is fed only once that connection is ready, when the service has answered
`session.update` with `session.updated` on the connection the client holds then. The client opens another connection
when one is not ready in 15 s, and a receipt for one it gave up does not count. The clip is fed in 100 ms chunks at
real-time pace, as the capture worklet does, and then finished. A case fails if the connection is refused, never
starts, or is not ready within 20 s, even when its clip is silent. It also fails when the connection it was ready on
closes while the clip is fed, or the client opens another (`connect:reconnected after ready`): the clip is not fed
again on the new one, so ready, every frame and the finish must be on one connection for a case to pass. And it fails
when the service closes that connection during the finish, before the client has its last words (`connect:closed during
finish`): the client may still finish from what it had, without saying the connection was lost. The runner only
observes the socket.

Output per case:
- `PASS`/`FAIL`;
- how far its connection got, e.g. `connection: ready on connection 2 (session.updated) → fed 30 frame(s) (sent up: 0 on
  connection 1, 0 on connection 2) → finished on connection 2`. The client keeps silence back, so a silent clip is fed
  in full and may send nothing up;
- the `transcription` field that was sent;
- the text produced.

`--private <dir>` adds clips that may not be published, such as real recordings, kept in a private location. The
directory has the same shape as this one: a `cases.json` and a `fixtures/` folder.

## Cases (`cases.json`)

A case can also set `empty` (no text at all), `noHan` (no Chinese characters), `noLatin` (no Latin letters), `nonSpeech` (audio without speech: any word of a sent prompt in the text fails it), `include` and `exclude`.

Every case fails if the text contains a `forbidden` string, or any `prompt` the client sent in `session.update`. The
service can return the prompt itself for audio without speech.

| Case | Clip | Setting | Expects |
|---|---|---|---|
| cough | two coughs | default, Chinese UI | no forbidden text |
| silence | 3 s of digital silence | default | no text at all |
| noise | 3 s of pink noise, RMS 0.02 (above the client's speech threshold, so it is sent) | default | no text at all |
| short-word | 「好的。」 | default | contains 好 |
| sentence | 「今天下午我们开会，讨论一下下周的发布计划。」 | default, Chinese UI | Simplified keywords |
| mixed | 「明天把 release notes 发给我，我再 review 一下。」 | default | both English terms and the Chinese part |
| traditional | the sentence clip | 繁體中文 | Traditional keywords, no Simplified ones |

## Clips (`fixtures/`)

24 kHz mono PCM16 WAV, the format the client receives from the capture worklet.

- Speech is AI-generated: OpenAI `gpt-audio`, voice `alloy`. Each line was kept only when the model's own transcript of
  its reading matched the script word for word.
- The coughs are cut from Wikimedia Commons “Cough 1.ogg” (public domain, ezwa via pdsounds.org), at 3.68–4.83 s and
  13.62–14.76 s.
- Silence and noise are generated (fixed seed).
