import { expect, it, vi } from 'vitest';

it('lets older browsers check a request without treating an absent method as a backend failure', async () => {
  const prototype = AbortSignal.prototype;
  const native = Object.getOwnPropertyDescriptor(prototype, 'throwIfAborted');
  try {
    Reflect.deleteProperty(prototype, 'throwIfAborted');
    vi.resetModules();
    await import('./polyfills');
    const controller = new AbortController();
    expect(() => controller.signal.throwIfAborted()).not.toThrow();
    const timeout = new DOMException('deadline', 'TimeoutError');
    controller.abort(timeout);
    expect(() => controller.signal.throwIfAborted()).toThrow(expect.objectContaining({ name: 'TimeoutError' }));
    const legacy = { aborted: true };
    expect(() => prototype.throwIfAborted.call(legacy)).toThrow(expect.objectContaining({ name: 'AbortError' }));
  } finally {
    if (native) Object.defineProperty(prototype, 'throwIfAborted', native);
    else Reflect.deleteProperty(prototype, 'throwIfAborted');
  }
});
