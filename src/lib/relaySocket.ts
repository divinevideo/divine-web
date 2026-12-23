// ABOUTME: A relay connection that can be waited for, for events that must not be sent late
// ABOUTME: The relay client keeps events sent while disconnected and can't take them back

import { NRelay1 } from '@nostrify/nostrify';
import { WebsocketEvent } from 'websocket-ts';

export class AwaitableRelay extends NRelay1 {
  private readonly closed = new AbortController();

  get isClosed(): boolean {
    return this.closed.signal.aborted;
  }

  override close(): Promise<void> {
    this.closed.abort(new Error('Relay connection closed'));
    return super.close();
  }

  /**
   * Resolves once connected, reconnecting if needed. Rejects when the signal
   * aborts or the relay is closed first, also while the connection is opening.
   */
  async waitUntilOpen(signal?: AbortSignal): Promise<void> {
    const combined = signal ? AbortSignal.any([signal, this.closed.signal]) : this.closed.signal;
    combined.throwIfAborted();
    if (this.socket.readyState === WebSocket.OPEN) return;

    // A connection that dropped while nothing used it stays closed until the next message.
    // Closing a subscription that doesn't exist counts as one, but sends nothing.
    this.send(['CLOSE', 'reconnect']);
    combined.throwIfAborted();
    const { socket } = this;
    if (socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        socket.removeEventListener(WebsocketEvent.open, onOpen);
        socket.removeEventListener(WebsocketEvent.close, onClose);
        combined.removeEventListener('abort', onAbort);
      };
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        // With no active subscriptions NRelay1 retires the wrapper. A
        // reconnecting wrapper still delivers its own next open event.
        if (socket.closedByUser) onOpen();
      };
      const onAbort = () => {
        cleanup();
        reject(combined.reason);
      };
      socket.addEventListener(WebsocketEvent.open, onOpen);
      socket.addEventListener(WebsocketEvent.close, onClose);
      combined.addEventListener('abort', onAbort, { once: true });
    });
    return this.waitUntilOpen(signal);
  }
}
