// ABOUTME: A relay connection that can be waited for, for events that must not be sent late
// ABOUTME: The relay client keeps events sent while disconnected and can't take them back

import { NRelay1 } from '@nostrify/nostrify';
import { WebsocketEvent } from 'websocket-ts';

export class AwaitableRelay extends NRelay1 {
  /**
   * Resolves once connected, reconnecting if needed. Rejects when the signal
   * aborts first, also while the connection is opening.
   */
  async waitUntilOpen(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.socket.readyState === WebSocket.OPEN) return;

    // A connection that dropped while nothing used it stays closed until the next message.
    // Closing a subscription that doesn't exist counts as one, but sends nothing.
    this.send(['CLOSE', 'reconnect']);
    const { socket } = this;
    await new Promise<void>((resolve, reject) => {
      const once = { once: true };
      const onOpen = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        socket.removeEventListener(WebsocketEvent.open, onOpen, once);
        reject(signal?.reason);
      };
      socket.addEventListener(WebsocketEvent.open, onOpen, once);
      signal?.addEventListener('abort', onAbort, once);
    });
    return this.waitUntilOpen(signal);
  }
}
