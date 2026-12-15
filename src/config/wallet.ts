// ABOUTME: Build-time switches for the built-in Cashu wallet and zaps
// ABOUTME: Everything is off unless explicitly enabled, and no mint is assumed

/** Shared with divine-mobile (coordination doc D2). */
export const ZAP_PRESET_AMOUNTS = [21, 50, 100, 500, 1000] as const;

/** Whether the built-in wallet and the zap button are shown at all. */
export function isCashuWalletEnabled(): boolean {
  return import.meta.env.VITE_CASHU_WALLET_ENABLED === 'true';
}

/**
 * Whether zaps may be sent as NIP-61 nutzaps.
 *
 * A nutzap locks ecash to the recipient before the event announcing it is
 * published, so it must stay off until the relay accepts kind 9321.
 */
export function isNutzapSendEnabled(): boolean {
  return isCashuWalletEnabled() && import.meta.env.VITE_CASHU_NUTZAPS_ENABLED === 'true';
}

/**
 * Mints a new wallet starts with, comma-separated in `VITE_CASHU_DEFAULT_MINTS`.
 * Empty by default: a mint holds users' funds, so choosing one is a product decision.
 */
export function getDefaultCashuMints(): string[] {
  const raw: unknown = import.meta.env.VITE_CASHU_DEFAULT_MINTS;
  if (typeof raw !== 'string' || raw === '') return [];
  return raw.split(',').map((mint) => mint.trim()).filter(Boolean);
}

/**
 * Origin of the server that gives an account a Lightning address paying into
 * its wallet, from `VITE_CASHU_LIGHTNING_ADDRESS_API`. Null unless the wallet
 * is on and the variable names an https origin: with it unset the wallet never
 * contacts that server.
 */
export function getLightningAddressApiUrl(): string | null {
  if (!isCashuWalletEnabled()) return null;
  const raw: unknown = import.meta.env.VITE_CASHU_LIGHTNING_ADDRESS_API;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const localDev = import.meta.env.DEV && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localDev) return null;
  return url.origin;
}
