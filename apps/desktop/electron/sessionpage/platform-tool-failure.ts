/**
 * The one way a platform tool (generate_video, transcribe_audio, web_search) says it failed. The agent relays this text
 * to people, so it answers what they ask: what happened, whether it cost them anything, and what to do next.
 *
 * `charge` states what billing actually did, never a guess: a request the gateway refused or a video task the provider
 * failed is refunded in full (gugu-cloud#248 settles a task at its pre-charge minus refunds); anything that may already
 * have been served says "may".
 */
export type PlatformToolCharge = 'not-charged' | 'may-be-charged'

const CHARGE_TEXT: Record<PlatformToolCharge, string> = {
  'not-charged': 'This was not charged.',
  'may-be-charged': 'This may still be charged.',
}

export function platformToolFailure(what: string, charge: PlatformToolCharge, next: string): Error {
  return new Error(`${what} ${CHARGE_TEXT[charge]} ${next}`)
}

/**
 * A gateway route that answered non-2xx: the gateway's own `error.message` when it gave one (it already says what happened
 * and what to do), otherwise a plain line with the status. ❌ Guess a cause the gateway did not name.
 */
export async function gatewayRefusal(response: Response, service: string): Promise<Error> {
  const said = await response.json().then((body: { error?: { message?: unknown } }) => body?.error?.message, () => undefined)
  return typeof said === 'string' && said.trim()
    ? new Error(said.trim())
    : platformToolFailure(`The ${service} service refused the request (HTTP ${response.status}).`, 'not-charged', 'Try again in a moment.')
}

/**
 * A video job that did not complete, by the reason model-access recorded (gugu-cloud video-jobs.ts). The job id stays
 * at the end for support; the reason code never stands in for a sentence.
 */
export function videoJobFailure(jobId: string, status: string, code: string | undefined, said?: string): Error {
  const job = `(video job ${jobId})`
  // The gateway named why it refused the submission: its words, not a guess from the code.
  if (said?.trim()) return new Error(`${said.trim()} ${job}`)
  switch (code ?? status) {
    case 'generation_failed':
      return platformToolFailure(
        'The video was not generated: the video provider refused or failed it, most often for content moderation or copyright.',
        'not-charged',
        `Tell the person and ask how they want to change the prompt before trying again: a rewritten prompt is no longer what they asked for, and each attempt is a new paid video. ${job}`)
    case 'submission_rejected':
      return platformToolFailure(
        'The video service refused the request before generating anything.',
        'not-charged',
        `Check the prompt and the duration (1 to 15 seconds), then try again. ${job}`)
    case 'submission_unknown':
      return platformToolFailure(
        'It is not certain whether the video request reached the provider; if it did, the video will not be posted to the chat.',
        'may-be-charged',
        `Wait a few minutes before trying again, since a new attempt is a separate paid video. ${job}`)
    case 'generation_timeout':
      return platformToolFailure(
        'The video took longer than 10 minutes and was abandoned; if the provider finishes it later, it will not be posted to the chat.',
        'may-be-charged',
        `Try again later, or with a shorter duration. ${job}`)
    default:
      return platformToolFailure(
        `The video job ended without a video (status ${status}${code ? `, ${code}` : ''}).`,
        'may-be-charged',
        `Try again later. ${job}`)
  }
}
