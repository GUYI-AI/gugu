import { describe, expect, it } from 'vitest';
import { formatMessage, stringifyLogValue } from './format';

describe('stringifyLogValue', () => {
  it('writes an object in full under every key it appears', () => {
    const shared = { id: 1, tags: ['a'] };
    expect(JSON.parse(stringifyLogValue({ first: shared, second: shared, list: [shared, shared] }))).toEqual({
      first: shared,
      second: shared,
      list: [shared, shared],
    });
    expect(formatMessage(['pair', [shared, shared]])).toBe(`pair ${JSON.stringify([shared, shared])}`);
  });

  it('still marks an object that contains itself, at any depth', () => {
    const self: Record<string, unknown> = { name: 'self' };
    self.again = self;
    const parent: { child: Record<string, unknown>; after?: unknown } = { child: {} };
    parent.child.parent = parent;
    parent.after = { parent };
    expect(JSON.parse(stringifyLogValue(self))).toEqual({ name: 'self', again: '[Circular]' });
    expect(JSON.parse(stringifyLogValue(parent))).toEqual({
      child: { parent: '[Circular]' },
      after: { parent: '[Circular]' },
    });
  });

  it('keeps finding the cycle after an error or a value with toJSON', () => {
    const holder: Record<string, unknown> = {
      error: new Error('boom'),
      custom: { toJSON: () => ({ nested: { ok: true } }) },
    };
    holder.self = holder;
    expect(JSON.parse(stringifyLogValue(holder))).toMatchObject({
      error: { name: 'Error', message: 'boom' },
      custom: { nested: { ok: true } },
      self: '[Circular]',
    });
  });
});
