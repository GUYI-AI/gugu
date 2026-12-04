/**
 * Read by the transcription model, never shown. Without a prompt, gpt-4o-transcribe writes Chinese in traditional or
 * simplified characters from one turn to the next; a prompt in simplified Chinese keeps it simplified.
 */
export const SIMPLIFIED_CHINESE_PROMPT = '这是一段普通话口述，请用简体中文转写，英文词照原样保留。'
