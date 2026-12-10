import type { Block } from '@session-chat/core/markdown/document';
import type { BlockDef } from './block-def';
import { htmlBlockDef } from './html/html.def';
import { mathBlockDef } from './math/math.def';

// registry boundary
export const BLOCK_REGISTRY: Record<Block['kind'], BlockDef<any, any>> = {
  html: htmlBlockDef,
  math: mathBlockDef,
};
