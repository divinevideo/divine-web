// ABOUTME: A relay connection that can be waited for, for events that must not be sent late
// ABOUTME: The relay client keeps events sent while disconnected and can't take them back

import { NRelay1, type NostrClientMsg } from '@nostrify/nostrify';
import { WebsocketEvent } from 'websocket-ts';

export class AwaitableRelay extends NRelay1 {
  private readonly closed = new AbortController();
  private readonly socketChanges = new EventTarget();

  get isClosed(): boolean {
    return this.closed.signal.aborted;
  }

  override close(): Promise<void> {
    this.closed.abort(new Error('Relay connection closed'));
    return super.close();
  }

  protected override send(message: NostrClientMsg): void {
    const previous = this.socket;
    try {
      super.send(message);
    } finally {
      if (this.socket !== previous) this.socketChanges.dispatchEvent(new Event('replace'));
    }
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
    return this.waitForConnectedSocket(combined);
  }

  private async waitForConnectedSocket(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const { socket } = this;
    if (socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      // The WebSocket wrapper retains regular listeners during dispatch.
      const once = { once: true };
      const cleanup = () => {
        socket.removeEventListener(WebsocketEvent.open, onSocketChange, once);
        this.socketChanges.removeEventListener('replace', onSocketChange);
        signal.removeEventListener('abort', onAbort);
      };
      const onSocketChange = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(signal.reason);
      };
      socket.addEventListener(WebsocketEvent.open, onSocketChange, once);
      this.socketChanges.addEventListener('replace', onSocketChange);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    // Other traffic can wake a new wrapper. Following it keeps this wait
    // bounded by the original signal without starting a reconnect loop.
    return this.waitForConnectedSocket(signal);
  }
}
