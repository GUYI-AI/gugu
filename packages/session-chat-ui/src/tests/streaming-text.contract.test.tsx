/** @jsxImportSource solid-js */
/**
 * streaming-text.contract — a reply streaming in draws its new text as it arrives: no animation, no element the committed
 * render does not have.
 *
 * A fade per word (removed) ran on the main thread: inline opacity cannot be composited, so dozens of words
 * fading at once restyled and repainted every frame while an agent wrote, most of the renderer's work during a reply.
 *
 * The streaming row mounts with the run's first words and then grows to the whole run, as a live reply does, so the reading
 * covers text that arrived after mount; the committed render of the same text is the control.
 */

import { messageUnitDef } from '@session-chat/components/rows/message/message.def'
import type { ChatMessage } from '@session-chat/model'
import { describe, expect, it } from 'vitest'
import { makeContractCtx, renderAndMeasureUnit } from './contract'

const WIDTH = 420
const TEXT =
  'Streaming text shows **each new word** as it arrives, while the words already ' +
  'on screen stay exactly where they were before the chunk landed.'
/** What the streaming row mounts with before the rest of TEXT arrives. */
const MOUNTED = 'Streaming text shows '

function message(id: string, streaming: boolean, text = TEXT): ChatMessage {
  // Distinct ids: parses are cached per message id.
  return { kind: 'message', id, role: 'assistant', text, streaming }
}

function inspectRun(host: HTMLElement): Record<string, number> {
  const run = host.querySelector<HTMLElement>('.gg-md')
  return {
    runText: run?.textContent?.length ?? 0,
    runHeight: run?.offsetHeight ?? -1,
    elements: run?.querySelectorAll('*').length ?? -1,
    animations: run?.getAnimations({ subtree: true }).length ?? -1,
  }
}

describe('streaming text', () => {
  it('draws the text that arrives while streaming as the committed render draws it, with no animation', async () => {
    const streaming = await renderAndMeasureUnit(messageUnitDef, message('stream-text', true, MOUNTED),
      makeContractCtx({ width: WIDTH }), inspectRun, {}, message('stream-text', true))
    const committed = await renderAndMeasureUnit(messageUnitDef, message('stream-text-committed', false),
      makeContractCtx({ width: WIDTH }), inspectRun)

    // The streaming row did grow to the whole run (else the reading compares two identical mounts).
    expect(streaming.inspected.runText).toBe(committed.inspected.runText)
    expect(streaming.inspected.animations).toBe(0)
    expect(streaming.inspected.elements).toBe(committed.inspected.elements)
    expect(streaming.inspected.runHeight).toBe(committed.inspected.runHeight)
    expect(streaming.dom).toBe(streaming.computed)
    expect(streaming.dom).toBe(committed.dom)
  })
})
