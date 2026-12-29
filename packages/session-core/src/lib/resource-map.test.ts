import { describe, expect, it, vi } from 'vitest';
import { ResourceMap } from './resource-map';

const make = () => {
  const teardown = vi.fn();
  return { teardown, map: new ResourceMap<string>({ teardown: (_key, value) => teardown(value) }) };
};

describe('ResourceMap', () => {
  it('tears a value down with its last release', async () => {
    const { map, teardown } = make();
    const one = await map.acquire('k', async () => 'value');
    const two = await map.acquire('k', async () => 'other');
    await one.release();
    expect(teardown).not.toHaveBeenCalled();
    await two.release();
    expect(teardown).toHaveBeenCalledExactlyOnceWith('value');
  });

  it('closes without waiting for a holder that never releases', async () => {
    const { map, teardown } = make();
    const held = await map.acquire('k', async () => 'value');
    await map.dispose();
    expect(teardown).toHaveBeenCalledExactlyOnceWith('value');
    // A release that comes later does nothing more.
    await held.release();
    expect(teardown).toHaveBeenCalledOnce();
  });

  it('tears down what was still being made when it closed, and refuses its acquirer', async () => {
    const { map, teardown } = make();
    let made!: (value: string) => void;
    const acquiring = map.acquire('k', () => new Promise<string>((resolve) => { made = resolve; }));
    const refused = expect(acquiring).rejects.toThrow('ResourceMap disposed');
    const disposing = map.dispose();
    made('value');
    await disposing;
    await refused;
    expect(teardown).toHaveBeenCalledExactlyOnceWith('value');
  });

  it('refuses to acquire once closed', async () => {
    const { map } = make();
    await map.dispose();
    const provision = vi.fn(async () => 'value');
    await expect(map.acquire('k', provision)).rejects.toThrow('ResourceMap disposed');
    expect(provision).not.toHaveBeenCalled();
  });

  it('waits for a teardown already under way', async () => {
    let finish!: () => void;
    const map = new ResourceMap<string>({ teardown: () => new Promise<void>((resolve) => { finish = resolve; }) });
    void (await map.acquire('k', async () => 'value')).release();
    let closed = false;
    const disposing = map.dispose().then(() => { closed = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    finish();
    await disposing;
  });
});
