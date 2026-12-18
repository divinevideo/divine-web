// ABOUTME: Lets a wallet say that a Lightning address registration request has ended
// ABOUTME: Kept apart from the wallet code so the app shell can listen without loading it

type Listener = (pubkey: string) => void;

const listeners = new Set<Listener>();

/**
 * A request to register `pubkey`'s Lightning address has ended, with an
 * answer or without one, so the server may now hold a registration for it.
 */
export function noteLightningRegistrationSettled(pubkey: string): void {
  for (const listener of [...listeners]) listener(pubkey);
}

/** Hear about every such request. Returns the function that stops listening. */
export function onLightningRegistrationSettled(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
