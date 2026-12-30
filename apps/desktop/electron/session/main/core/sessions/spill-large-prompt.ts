import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Maximum first message (in bytes, as the agent receives it) we pass directly on the command line. Beyond this it
 * goes to a temporary markdown file and the agent gets a short pointer message instead.
 *
 * Large prompts (e.g. a Linear issue description plus its full comment/activity context) can blow past OS argument
 * limits and crash the underlying CLI — see ENG-1546, where Kilo Code interpreted the prompt as a path and threw
 * ENAMETOOLONG. Bytes, not characters: those limits count bytes, and a Chinese character is three.
 */
const MAX_INLINE_PROMPT_BYTES = 16_384;

const TEMP_DIR_PREFIX = 'gugu-prompt-';
const CONTEXT_FILE_NAME = 'task-context.md';

/** Build the short pointer message handed to the agent in place of a prompt that stays off the command line. */
function buildPromptPointerMessage(filePath: string): string {
  return (
    `The full task context could not be passed on the command line, so it has ` +
    `been written to a file. Read the file at ${filePath} and complete the task ` +
    `described in it.`
  );
}

export type SpillLargePromptResult = {
  /** What the agent receives: `render` of the original prompt, or of a short pointer message to the spilled file. */
  prompt: string;
  /** Removes the temp file once the session no longer needs it (no-op if not spilled). */
  cleanup: () => Promise<void>;
};

/**
 * `render` writes the prompt as the agent receives it: a first message from a chat is wrapped in its delivery
 * envelope, which stays whole when only the words inside go to the file. `carries` says what the program's command
 * line hands on as written; an envelope it cannot carry goes to the file too. A file that cannot be written fails
 * the start.
 */
export async function spillLargePrompt(
  prompt: string,
  render: (text: string) => string = (text) => text,
  carries: (argument: string) => boolean = () => true
): Promise<SpillLargePromptResult> {
  const whole = render(prompt);
  if (Buffer.byteLength(whole) <= MAX_INLINE_PROMPT_BYTES && carries(whole)) {
    return { prompt: whole, cleanup: () => Promise.resolve() };
  }

  const dir = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const filePath = join(dir, CONTEXT_FILE_NAME);
    const pointer = buildPromptPointerMessage(filePath);
    const wrapped = render(pointer);
    const enveloped = carries(wrapped);
    await writeFile(filePath, enveloped ? prompt : whole, 'utf8');
    return { prompt: enveloped ? wrapped : pointer, cleanup };
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
}
