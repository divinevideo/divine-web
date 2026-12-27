import { useState, useCallback } from 'react';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useToast } from '@/hooks/useToast';
import type { LN } from '@getalby/sdk';
import { NwcPaymentError, classifyNwcError } from '@/lib/zaps/nwcOutcome';
type AlbySdk = typeof import('@getalby/sdk');

const SDK_LOAD_TIMEOUT_MS = 10000;
const PAYMENT_TIMEOUT_MS = 15000;
/** Shown when the lazily loaded wallet SDK can't be fetched: a network or deploy problem, not the wallet's. */
const SDK_LOAD_FAILED = 'Couldn\'t load the wallet tools';

let albySdkPromise: Promise<AlbySdk> | null = null;
function loadAlbySdk(): Promise<AlbySdk> {
  if (!albySdkPromise) {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Wallet SDK load timeout')), SDK_LOAD_TIMEOUT_MS);
    });
    albySdkPromise = Promise.race([import('@getalby/sdk'), timeout])
      .catch((error) => {
        albySdkPromise = null;
        console.error('Failed to load the NWC SDK:', error);
        throw new Error(SDK_LOAD_FAILED);
      })
      .finally(() => clearTimeout(timeoutId));
  }
  return albySdkPromise;
}

export interface NWCConnection {
  connectionString: string;
  alias?: string;
  isConnected: boolean;
  client?: LN;
}

export interface NWCInfo {
  alias?: string;
  color?: string;
  pubkey?: string;
  network?: string;
  methods?: string[];
  notifications?: string[];
}

export function useNWCInternal() {
  const { toast } = useToast();
  const [connections, setConnections] = useLocalStorage<NWCConnection[]>('nwc-connections', []);
  const [activeConnection, setActiveConnection] = useLocalStorage<string | null>('nwc-active-connection', null);
  const [connectionInfo, setConnectionInfo] = useState<Record<string, NWCInfo>>({});

  // Add new connection
  const addConnection = async (uri: string, alias?: string): Promise<boolean> => {
    const parseNWCUri = (uri: string): { connectionString: string } | null => {
      try {
        if (!uri.startsWith('nostr+walletconnect://') && !uri.startsWith('nostrwalletconnect://')) {
          console.error('Invalid NWC URI protocol:', { protocol: uri.split('://')[0] });
          return null;
        }
        return { connectionString: uri };
      } catch (error) {
        console.error('Failed to parse NWC URI:', error);
        return null;
      }
    };

    const parsed = parseNWCUri(uri);
    if (!parsed) {
      toast({
        title: 'That URI isn\'t right.',
        description: 'Double-check the connection string and try again.',
        variant: 'destructive',
      });
      return false;
    }

    const showAlreadyConnected = () => toast({
      title: 'Already plugged in.',
      description: 'This wallet is already connected.',
      variant: 'destructive',
    });
    if (connections.some(c => c.connectionString === parsed.connectionString)) {
      showAlreadyConnected();
      return false;
    }

    let LN: AlbySdk['LN'];
    try {
      ({ LN } = await loadAlbySdk());
    } catch {
      toast({
        title: 'Wallet tools didn\'t load.',
        description: 'Check your connection and try again.',
        variant: 'destructive',
      });
      return false;
    }

    try {
      let timeoutId: NodeJS.Timeout | undefined;
      const testPromise = new Promise((resolve, reject) => {
        try {
          const client = new LN(parsed.connectionString);
          resolve(client);
        } catch (error) {
          reject(error);
        }
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Connection test timeout')), 10000);
      });

      try {
        await Promise.race([testPromise, timeoutPromise]) as LN;
        if (timeoutId) clearTimeout(timeoutId);
      } catch (error) {
        if (timeoutId) clearTimeout(timeoutId);
        throw error;
      }

      const connection: NWCConnection = {
        connectionString: parsed.connectionString,
        alias: alias || 'NWC Wallet',
        isConnected: true,
      };

      let added = false;
      let isFirstConnection = false;
      setConnections(current => {
        if (current.some(c => c.connectionString === connection.connectionString)) return current;

        added = true;
        isFirstConnection = current.length === 0;
        return [...current, connection];
      });
      if (!added) {
        showAlreadyConnected();
        return false;
      }

      setConnectionInfo(prev => ({
        ...prev,
        [connection.connectionString]: {
          alias: connection.alias,
          methods: ['pay_invoice'],
        },
      }));

      setActiveConnection(current => isFirstConnection || !current ? connection.connectionString : current);

      toast({
        title: 'Wallet connected.',
        description: `${connection.alias} is ready to zap.`,
      });

      return true;
    } catch (error) {
      console.error('NWC connection failed:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';

      toast({
        title: 'Connection didn\'t take.',
        description: `Couldn't reach the wallet: ${errorMessage}`,
        variant: 'destructive',
      });
      return false;
    }
  };

  // Remove connection
  const removeConnection = (connectionString: string) => {
    const filtered = connections.filter(c => c.connectionString !== connectionString);
    setConnections(filtered);

    if (activeConnection === connectionString) {
      const newActive = filtered.length > 0 ? filtered[0].connectionString : null;
      setActiveConnection(newActive);
    }

    setConnectionInfo(prev => {
      const newInfo = { ...prev };
      delete newInfo[connectionString];
      return newInfo;
    });

    toast({
      title: 'Wallet unplugged.',
      description: 'Connection removed.',
    });
  };

  // Get active connection
  const getActiveConnection = useCallback((): NWCConnection | null => {
    if (!activeConnection && connections.length > 0) {
      setActiveConnection(connections[0].connectionString);
      return connections[0];
    }

    if (!activeConnection) return null;

    const found = connections.find(c => c.connectionString === activeConnection);
    return found || null;
  }, [activeConnection, connections, setActiveConnection]);

  /**
   * Pay an invoice through a connected wallet.
   *
   * Rejects with `NwcPaymentError`. Its `outcome` says whether the invoice is
   * known not to have been paid; a caller must not pay it another way unless
   * the outcome is `failed`.
   *
   * `mayPay` is asked right before the request goes out, after the wallet
   * tools have loaded, which can take seconds the first time. Unless it answers
   * true, nothing is sent and the payment fails with outcome `failed`.
   */
  const sendPayment = useCallback(async (
    connection: NWCConnection,
    invoice: string,
    options: { mayPay?: () => Promise<boolean> } = {},
  ): Promise<{ preimage: string }> => {
    // Everything up to the payment request fails before anything is sent.
    if (!connection.connectionString) {
      throw new NwcPaymentError('Invalid connection: missing connection string', 'failed');
    }
    // A failed SDK load already carries a message fit for the payment toast; it is
    // not the wallet's fault, so it skips the "Failed to create NWC client" wrapping.
    let sdk: AlbySdk;
    try {
      sdk = await loadAlbySdk();
    } catch (error) {
      throw new NwcPaymentError(error instanceof Error ? error.message : SDK_LOAD_FAILED, 'failed');
    }

    // Without a relay or a secret the SDK gives up before sending anything, with an
    // error it does not type. Check with the SDK's own parser, where it is known
    // that nothing was sent.
    const parse = sdk.nwc?.NWCClient?.parseWalletConnectUrl;
    if (parse) {
      let secret: string | undefined;
      try {
        secret = parse(connection.connectionString).secret;
      } catch {
        throw new NwcPaymentError('Invalid connection: missing relay', 'failed');
      }
      if (!secret) throw new NwcPaymentError('Invalid connection: missing secret', 'failed');
    }

    let client: LN;
    try {
      client = new sdk.LN(connection.connectionString);
    } catch (error) {
      console.error('Failed to create NWC client:', error);
      throw new NwcPaymentError(
        `Failed to create NWC client: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'failed',
      );
    }

    if (options.mayPay && !(await options.mayPay().catch(() => false))) {
      throw new NwcPaymentError('Payment stopped before it was sent', 'failed');
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timedOut = Symbol('timed out');
    const timeout = new Promise<typeof timedOut>((resolve) => {
      timeoutId = setTimeout(() => resolve(timedOut), PAYMENT_TIMEOUT_MS);
    });
    try {
      const response = await Promise.race([client.pay(invoice), timeout]);
      // Giving up on the wait does not recall the request: the wallet may still pay.
      if (response === timedOut) throw new NwcPaymentError('Payment timed out. Please try again.', 'unknown');
      return response as { preimage: string };
    } catch (error) {
      if (error instanceof NwcPaymentError) throw error;
      console.error('NWC payment failed:', error);
      const { outcome, code } = classifyNwcError(error, sdk.nwc);
      const message = code === 'INSUFFICIENT_BALANCE' && outcome === 'failed'
        ? 'Insufficient balance in connected wallet.'
        : sdk.nwc?.Nip47TimeoutError && error instanceof sdk.nwc.Nip47TimeoutError
          ? 'Payment timed out. Please try again.'
          : `Payment failed: ${error instanceof Error ? error.message : 'unknown error'}`;
      throw new NwcPaymentError(message, outcome, code);
    } finally {
      clearTimeout(timeoutId);
    }
  }, []);

  return {
    connections,
    activeConnection,
    connectionInfo,
    addConnection,
    removeConnection,
    setActiveConnection,
    getActiveConnection,
    sendPayment,
  };
}