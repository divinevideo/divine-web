export interface IconicClassicsListConfig {
  readonly pubkey: string;
  readonly dTag: string;
  readonly kind: 30005;
}

const HEX_PUBKEY_PATTERN = /^[0-9a-f]{64}$/i;

export const ICONIC_CLASSICS_LIST: IconicClassicsListConfig = {
  pubkey: 'c4a39f1291291d452405cd8ddd798c4a29a3858c52cd0d843f1f6852cf17682e',
  dTag: 'list_1786035330778',
  kind: 30005,
};

export function getIconicClassicsListConfig(
  env: Record<string, string | undefined> = import.meta.env
): IconicClassicsListConfig {
  const rawPubkey = env.VITE_ICONIC_CLASSICS_PUBKEY?.trim();
  const rawDTag = env.VITE_ICONIC_CLASSICS_DTAG?.trim();

  return {
    pubkey: rawPubkey && HEX_PUBKEY_PATTERN.test(rawPubkey)
      ? rawPubkey.toLowerCase()
      : ICONIC_CLASSICS_LIST.pubkey,
    dTag: rawDTag ? rawDTag : ICONIC_CLASSICS_LIST.dTag,
    kind: 30005,
  };
}
