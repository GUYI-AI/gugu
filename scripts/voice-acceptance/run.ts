// Voice input acceptance: plays each fixed clip through the desktop client's own transcription path (gateway ticket,
// WebSocket, session.update assembly, streaming, script conversion) against the real service and judges the text
// that would land in the composer draft. It spends real transcription credits, so it runs only by hand and never in CI.
//
//   GUGU_SUPABASE_URL=… GUGU_SUPABASE_ANON_KEY=… pnpm voice:acceptance --session <supabase session JSON> [--only <case>]
//     [--private <dir>]   also run the clips in <dir> (its own cases.json and fixtures/), kept outside this repository
//     [--model <id>]      transcribe with this model from the service's list instead of its recommended one
//
// Exit code 0 only when every case passes. See README.md for the clips and what each one expects.
import type { VoiceInputLanguage } from '../../apps/desktop/shared/device-preferences'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { getRendererSession, publishRendererSession } from '../../apps/desktop/src/lib/account/sessionPublication'
import { chooseVoiceModel, createGatewayVoiceAccess, fetchVoiceModels } from '../../apps/desktop/src/lib/voice/voice-models'
import { RealtimeTranscription } from '../../apps/desktop/src/lib/voice/realtime-transcription'
import { segmentTranscriber } from '../../apps/desktop/src/lib/voice/segment-transcription'
import * as voiceLanguage from '../../apps/desktop/src/lib/voice/voice-language'

interface Case { name: string; file: string; language: VoiceInputLanguage; locale: string; empty?: boolean; nonSpeech?: boolean; noHan?: boolean; noLatin?: boolean; include?: string[]; exclude?: string[]; dir: string }
const here = __dirname
const { values: args } = parseArgs({ options: { session: { type: 'string' }, only: { type: 'string' }, private: { type: 'string' }, model: { type: 'string' } } })
/** A clip directory holds `cases.json` and the WAV files it names; `--private` adds one kept outside this repository. */
function load(dir: string) {
  const set = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')) as { forbidden?: string[]; cases: Omit<Case, 'dir'>[] }
  return { forbidden: set.forbidden ?? [], cases: set.cases.map(item => ({ ...item, dir: join(dir, 'fixtures') })) }
}
const sets = [load(here), ...(args.private ? [load(args.private)] : [])]
const forbidden = sets.flatMap(set => set.forbidden)
const cases = sets.flatMap(set => set.cases)
if (!args.session) throw new Error('--session <file> is required: a Supabase session JSON (access_token, user) of a test account')
publishRendererSession('SIGNED_IN', JSON.parse(readFileSync(args.session, 'utf8')))

// @@@older-commits - the runner also replays commits from before the script existed (the red half of red/green):
// there `transcriptionLanguage` took the interface locale too and there was no script conversion, so both are optional.
const lang = voiceLanguage as unknown as Record<string, unknown>
const language = (choice: string, locale: string) =>
  (lang.transcriptionLanguage as (choice: string, locale: string) => voiceLanguage.TranscriptionLanguage)(choice, locale)
const converter = async (choice: string, locale: string): Promise<(text: string) => string> => {
  if (typeof lang.transcriptConverter !== 'function') return text => text
  const script = (lang.transcriptScript as (choice: string, locale: string) => unknown)(choice, locale)
  return (lang.transcriptConverter as (script: unknown) => Promise<(text: string) => string>)(script)
}

// Observe (never alter) what the client sends: the transcription field of each session.update, and how many audio frames
// went up on each socket (the client keeps silence back, so a silent clip may send none).
const sent: Record<string, unknown>[] = []
const appended = new WeakMap<object, number>()
/** Sockets the client closed itself; any other close is the service's (or the network's). */
const closedByClient = new WeakSet<object>()
const NativeSocket = globalThis.WebSocket
globalThis.WebSocket = class extends NativeSocket {
  override send(data: Parameters<WebSocket['send']>[0]) {
    const message = typeof data === 'string' ? JSON.parse(data) as { type?: string; session?: { audio: { input: { transcription: Record<string, unknown> } } } } : {}
    if (message.type === 'session.update' && message.session) sent.push(message.session.audio.input.transcription)
    if (message.type === 'input_audio_buffer.append') appended.set(this, (appended.get(this) ?? 0) + 1)
    super.send(data)
  }
  override close(...args: Parameters<WebSocket['close']>) {
    closedByClient.add(this)
    super.close(...args)
  }
} as typeof WebSocket

/** 24 kHz mono PCM16 WAV, the format the capture worklet hands the client. */
function pcm(dir: string, file: string) {
  const wav = readFileSync(join(dir, file))
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 24000
    || wav.readUInt16LE(34) !== 16) throw new Error(`${file}: expected 24 kHz mono PCM16 WAV`)
  let at = 12
  while (wav.toString('ascii', at, at + 4) !== 'data') at += 8 + wav.readUInt32LE(at + 4)
  return new Uint8Array(wav.subarray(at + 8, at + 8 + wav.readUInt32LE(at + 4)))
}

const CHUNK = 24000 * 2 / 10
// Longer than the gateway call's own 15 s timeout, so a service that does not answer is reported in its own words.
const READY_WAIT_MS = 20000

/**
 * One case on one connection: ready, the clip fed in real time, finished. Ready is the service's session.updated on the
 * connection the client holds now (`listen`), not the return of `start()`: the client opens another when one is not
 * ready in 15 s, and a receipt for one it gave up never counts for the next. A clip is fed only once its connection is
 * ready: fed before, a clip shorter than connecting ended before the service answered, and a silent one passed without
 * reaching it (gugu-dev#2943). `connection` says how far the run got, and on which connection (1 = the first).
 */
async function transcribe(item: Case) {
  sent.length = 0
  const convert = await converter(item.language, item.locale)
  const access = createGatewayVoiceAccess(async () => chooseVoiceModel(await fetchVoiceModels(), args.model ?? null))
  let draft = ''
  const failures: string[] = []
  const connection: string[] = []
  // The client reports a refused connection only as `incomplete`, and not at all for a clip without speech.
  let refused = ''
  let attempted = false
  const sockets: object[] = []
  let readyOn = 0
  // The connection a case passes on is the one it was ready on: lost while the clip was fed or finished (closed, or the
  // client on another), the clip did not all reach one connection. The script does not feed it again on the next one.
  let finishing = false, finished = false, dropped = false
  const reconnected = () => readyOn > 0 && (dropped || sockets.length !== readyOn)
  let ready: (on: number) => void = () => {}
  const readied = new Promise<number>(resolve => { ready = resolve })
  let refusedFirst: () => void = () => {}
  const firstRefused = new Promise<void>(resolve => { refusedFirst = resolve })
  const client = new RealtimeTranscription({
    connect: async () => {
      attempted = true
      try {
        const opened = await access.connect()
        refused = ''
        // The client types it as its VoiceSocket; here it is the WebSocket above (voice-access makes it with `new WebSocket`).
        const socket = opened.socket as unknown as WebSocket
        const on = sockets.push(socket)
        socket.addEventListener('close', () => {
          if (on !== readyOn) return
          if (!finishing) dropped = true
          // Closed by the service before the client had its last words: the client may still settle from the files,
          // without saying the connection was lost (gugu-dev#2943 follow-up).
          else if (!finished && !closedByClient.has(socket)) failures.push(`connect:closed during finish (connection ${readyOn})`)
        })
        socket.addEventListener('message', event => {
          if (on !== sockets.length || typeof event.data !== 'string') return
          if ((JSON.parse(event.data) as { type?: string }).type === 'session.updated') { readyOn ||= on; ready(on) }
        })
        return opened
      } catch (error) { refused = (error as { reason?: string }).reason ?? String(error); refusedFirst(); throw error }
    },
    language: language(item.language, item.locale),
    files: segmentTranscriber(getRendererSession()?.user.id, language(item.language, item.locale)),
    append: segments => { draft += segments.map(convert).join('') }, partial: () => {}, changed: () => {},
    failure: (kind, reason) => failures.push(reason ? `${kind}:${reason}` : kind),
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    void client.start()
    // start() → open() calls connect before its first await (realtime-transcription.ts): no attempt here means none is
    // coming. An await put in front of it would fail every case with this, never pass one.
    if (!attempted) failures.push('connect:never started')
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), READY_WAIT_MS) })
    const outcome = attempted ? await Promise.race([readied.then(() => 'ready' as const), firstRefused.then(() => 'refused' as const), late]) : 'never'
    clearTimeout(timer)
    if (outcome === 'late') failures.push(`connect:no session.updated within ${READY_WAIT_MS / 1000} s`)
    // Said here: a reconnect that works later clears `refused`, and this clip was not fed.
    if (outcome === 'refused') failures.push(`connect:${refused}`)
    connection.push(outcome === 'ready' ? `ready on connection ${readyOn} (session.updated)` : outcome === 'refused' ? `refused (${refused})`
      : outcome === 'late' ? `not ready (${sockets.length} connection(s) opened)` : 'never started')
    if (outcome === 'ready') {
      const start = performance.now()
      // Real time, in the worklet's 100 ms chunks: follow the audio clock, including the time spent processing each frame.
      const audio = pcm(item.dir, item.file)
      let frames = 0
      for (let at = 0; at < audio.length && !failures.length && !reconnected(); at += CHUNK) {
        const frame = audio.subarray(at, at + CHUNK)
        const due = start + (at + frame.length) / 48
        await new Promise(resolve => setTimeout(resolve, Math.max(0, due - performance.now())))
        client.audio(frame)
        frames++
      }
      const up = sockets.map((socket, index) => `${appended.get(socket) ?? 0} on connection ${index + 1}`).join(', ')
      connection.push(`fed ${frames} frame(s) (sent up: ${up})`)
    }
    if (reconnected()) failures.push(`connect:reconnected after ready (ready on connection ${readyOn}, ${dropped ? 'it closed' : `connection ${sockets.length} opened`})`)
    finishing = true
    await client.finish()
    finished = true
    if (reconnected() && !failures.some(failure => failure.startsWith('connect:reconnected after ready'))) {
      failures.push(`connect:reconnected after ready (ready on connection ${readyOn}, connection ${sockets.length} opened while finishing)`)
    }
    connection.push(sockets.length ? `finished on connection ${sockets.length}` : 'finished')
  } finally { clearTimeout(timer); client.dispose(); access.dispose() }
  const lost = refused && !failures.includes(`connect:${refused}`) ? [`connect:${refused}`] : []
  return { draft, failures: [...failures, ...lost], sent: [...sent], connection }
}

function judge(item: Case, draft: string, prompts: string[]) {
  const problems: string[] = []
  for (const text of new Set([...forbidden, ...prompts])) if (draft.includes(text)) problems.push(`contains 「${text}」`)
  // Audio without speech that comes back with any word of a prompt is the prompt leaking, even when not word for word.
  if (item.nonSpeech) {
    const words = new Set(prompts.flatMap(prompt => prompt.match(/[A-Za-z]{3,}|\p{Script=Han}{2,}/gu) ?? []).map(word => word.toLowerCase()))
    for (const word of words) if (draft.toLowerCase().includes(word)) problems.push(`contains prompt word 「${word}」`)
  }
  if (item.empty && draft.trim()) problems.push('expected no text')
  if (item.noHan && /\p{Script=Han}/u.test(draft)) problems.push('contains Chinese characters')
  if (item.noLatin && /\p{Script=Latin}/u.test(draft)) problems.push('contains Latin letters')
  for (const text of item.include ?? []) if (!draft.toLowerCase().includes(text.toLowerCase())) problems.push(`missing 「${text}」`)
  for (const text of item.exclude ?? []) if (draft.includes(text)) problems.push(`contains 「${text}」`)
  return problems
}

async function main() {
  // The renderer's network. This process has no `document`, so the client's first cloud call throws unless one is
  // installed. The client loads this module with import(); a static import here would be a second copy of it.
  const { installEgress, runtimeEgress } = await import('../../packages/core/src/shared/egress')
  installEgress(runtimeEgress())
  let failed = 0
  for (const item of cases.filter(item => !args.only || item.name === args.only)) {
    const { draft, failures, sent, connection } = await transcribe(item)
    // Any prompt the client sent is forbidden in the result as well: the service can echo it back on non-speech.
    const prompts = sent.map(field => field.prompt).filter((text): text is string => typeof text === 'string')
    const problems = [...failures.map(failure => `client failure ${failure}`), ...judge(item, draft, prompts)]
    if (problems.length) failed++
    console.log(`${problems.length ? 'FAIL' : 'PASS'} ${item.name} (${item.language}, ${item.locale} UI)`)
    console.log(`  connection: ${connection.join(' → ')}`)
    console.log(`  sent: ${JSON.stringify(sent)}`)
    console.log(`  text: ${JSON.stringify(draft)}`)
    for (const problem of problems) console.log(`  - ${problem}`)
  }
  console.log(failed ? `${failed} case(s) failed` : 'all cases passed')
  process.exit(failed ? 1 : 0)
}
main().catch(error => { console.error(error); process.exit(2) })
