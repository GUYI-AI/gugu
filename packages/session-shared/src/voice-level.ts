/**
 * Speech is louder than this on the PCM worklet's 0–1 level, which is five times the RMS. Transcription cuts segments
 * by it and the phone composer's hint listens by it.
 */
export const SPEECH_LEVEL = 0.05
