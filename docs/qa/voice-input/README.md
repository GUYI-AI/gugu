# Dictation checks

The screenshots use a fixed response in the real composer. Start with “Let’s meet for coffee.” and put the caret immediately before “for”. Dictate “at four ” and stop. Check for “Let’s meet at four for coffee.” and no editor focus event.

| Layout | Before | After |
| --- | --- | --- |
| Desktop | ![Desktop before](desktop-before.png) | ![Desktop after](desktop-after.png) |
| Phone width | ![Phone before](phone-before.png) | ![Phone after](phone-after.png) |

## Stop and recovery

Warm up Chromium with the desktop caret test. The composer browser tests record `voice-stop-to-editable/<layout>/<action>` in the browser’s Performance timeline. Each measurement starts when Stop is pressed and ends when the preview is editable and Send is enabled. The tests withhold the final response until both conditions are met. They cover ordinary completion, missing words and a disconnected socket, and verify that late responses preserve user edits and sent messages.

After Stop or direct Send, each segment takes the text from the file endpoint. If that request fails, or has not answered after 3 seconds, a complete live text stands in, and a later file answer changes neither the draft nor a sent message. Without a complete text, direct Send waits up to 15 seconds. Stop lets the user edit immediately and waits up to 30 seconds before requesting recovery. The file request gets a separate 30 seconds plus one third of the recording duration. A retry resumes at the first unfinished file. The capture limit is 30 minutes. Check that the draft remains editable when capture stops automatically.

## Recorded gateway events

The tests in `tests/unit/desktop/voice/realtime-transcription.test.ts` replay anonymized events from two stalls, two reconnects and two music checks. The music checks use [librosa example recordings](https://librosa.org/doc/latest/recordings.html), with 30 seconds of Vibe Ace following 10 seconds of speech, and 30 seconds of ragtime alone. Sustained music can trigger a background file request. The instrumental recording returned empty text on both paths.

- Each frame stores elapsed milliseconds, the number of active 10 ms steps in a 100 ms frame, and their RMS in PCM16 units. For a quiet frame the RMS covers all steps.
- Each event stores elapsed milliseconds, event type and a character count or duration where applicable. Tests substitute repeated characters using the recorded lengths. No recording, transcript or service identifiers are included.
- A second session update marks the first observed request on a new connection. The tests simulate the close there and verify that no old audio is sent to the new connection. A separate test isolates the service duration shortfall by delivering a fresh final without a disconnect.

## Follow-up

- Check formulas and spoken math terms with equivalent spellings scored separately.
- Check short replies, repeated phrases and numbers in overlapping speech.
- Verify the native keyboard stays closed throughout dictation on a physical phone.
- Measure first-word latency separately from connection setup.
