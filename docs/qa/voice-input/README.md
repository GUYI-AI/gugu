# Dictation checks

The screenshots use a fixed response in the real composer. Start with “Let’s meet for coffee.” and put the caret immediately before “for”. Dictate “at four ” and stop. Check for “Let’s meet at four for coffee.” and no editor focus event.

| Layout | Before | After |
| --- | --- | --- |
| Desktop | ![Desktop before](desktop-before.png) | ![Desktop after](desktop-after.png) |
| Phone width | ![Phone before](phone-before.png) | ![Phone after](phone-after.png) |

## Stop and recovery

Warm up Chromium with the desktop caret test. Set `VITE_VOICE_TIMING=1` for the composer browser tests to log the elapsed time from pressing Stop until the preview is editable and Send is enabled. Hold the final response until both conditions are met. Exercise ordinary completion, missing words and a disconnected socket. Verify that user edits and sent messages survive a late response.

The music check uses [librosa example recordings](https://librosa.org/doc/latest/recordings.html). Append 60 seconds of instrumental audio to 10 seconds of speech, looping short recordings. Use the waltz, ragtime, Brahms, Nutcracker, Vibe Ace, Choice, both Drese performances and solo trumpet. Replay mono PCM16 at 24 kHz in 100 ms frames. Stop providing words 0.6 seconds into the music, report all sent audio as received, and check that no file request starts. Separately withhold words after 22.7 seconds of a 90-second monologue and 10.4 seconds of a 60-second conversation. Both should request recovery. A disconnect must trigger recovery independently of the music check.

## Follow-up

- Check formulas and spoken math terms with equivalent spellings scored separately.
- Check short replies, repeated phrases and numbers in overlapping speech.
- Verify the native keyboard stays closed throughout dictation on a physical phone.
- Measure first-word latency separately from connection setup.
