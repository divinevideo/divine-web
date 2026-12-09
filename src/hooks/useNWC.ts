import { useState, useCallback } from 'react';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useToast } from '@/hooks/useToast';
import type { LN } from '@getalby/sdk';

type AlbySdk = typeof import('@getalby/sdk');

const SDK_LOAD_TIMEOUT_MS = 10000;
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

  // Send payment using the SDK
  const sendPayment = useCallback(async (
    connection: NWCConnection,
    invoice: string
  ): Promise<{ preimage: string }> => {
    if (!connection.connectionString) {
      throw new Error('Invalid connection: missing connection string');
    }

    // A failed SDK load already carries a message fit for the payment toast; it is
    // not the wallet's fault, so it skips the "Failed to create NWC client" wrapping.
    const { LN: LNClient } = await loadAlbySdk();

    let client: LN;
    try {
      client = new LNClient(connection.connectionString);
    } catch (error) {
      console.error('Failed to create NWC client:', error);
      throw new Error(`Failed to create NWC client: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }

    try {
      let timeoutId: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Payment timeout after 15 seconds')), 15000);
      });

      const paymentPromise = client.pay(invoice);

      try {
        const response = await Promise.race([paymentPromise, timeoutPromise]) as { preimage: string };
        if (timeoutId) clearTimeout(timeoutId);
        return response;
      } catch (error) {
        if (timeoutId) clearTimeout(timeoutId);
        throw error;
      }
    } catch (error) {
      console.error('NWC payment failed:', error);

      if (error instanceof Error) {
        if (error.message.includes('timeout')) {
          throw new Error('Payment timed out. Please try again.');
        } else if (error.message.includes('insufficient')) {
          throw new Error('Insufficient balance in connected wallet.');
        } else if (error.message.includes('invalid')) {
          throw new Error('Invalid invoice or connection. Please check your wallet.');
        } else {
          throw new Error(`Payment failed: ${error.message}`);
        }
      }

      throw new Error('Payment failed with unknown error');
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